// Live end-to-end check against a RUNNING server (default http://127.0.0.1:8000).
// Exercises the real engine/loader modules over real HTTP:
//   1. publish v2 while the switch is HELD -> old board keeps running,
//      swap happens only after play ends and we are back at row scan
//   2. v3 download fails midway -> old board stays; retry fetches only
//      the missing clip
//   3. cards sharing one clip -> downloaded exactly once
//
// Usage: node tests/live_e2e.mjs   (server must be running)
import assert from 'node:assert/strict';
import {
  createEngine,
  createAudioLoader,
  createBoardSync,
  Phase,
} from '../commboard/static/js/scan-engine.js';

const BASE = process.env.BASE || 'http://127.0.0.1:8000';

// tiny WAV generator (300ms tone) so we can upload fresh clips
function wavBytes(freq) {
  const rate = 8000, n = rate * 0.3;
  const data = Buffer.alloc(44 + n * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + n * 2, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28);
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36);
  data.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) data.writeInt16LE(Math.round(9000 * Math.sin(2 * Math.PI * freq * i / rate)), 44 + i * 2);
  return data;
}

async function uploadWav(freq, name) {
  const fd = new FormData();
  fd.append('file', new Blob([wavBytes(freq)], { type: 'audio/wav' }), name);
  const resp = await fetch(`${BASE}/api/audio`, { method: 'POST', body: fd });
  assert.ok(resp.ok, `upload failed: ${resp.status}`);
  return (await resp.json()).id;
}

async function publish(rows) {
  const resp = await fetch(`${BASE}/api/board`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rows }),
  });
  assert.ok(resp.ok, `publish failed: ${resp.status}`);
  return (await resp.json()).version;
}

const fetchBoard = async () => {
  const resp = await fetch(`${BASE}/api/board`, { cache: 'no-store' });
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`board HTTP ${resp.status}`);
  return resp.json();
};

// ---- setup: current board, engine/loader wired to the live server ----
const v1 = (await fetchBoard()).version;
console.log(`server board at v${v1}`);

const fetchCounts = new Map();
const broken = new Set(); // ids that must "fail to download" (simulated outage)
const loader = createAudioLoader(async (id) => {
  fetchCounts.set(id, (fetchCounts.get(id) || 0) + 1);
  if (broken.has(id)) throw new Error(`simulated network failure for ${id}`);
  const resp = await fetch(`${BASE}/api/audio/${id}`);
  if (!resp.ok) throw new Error(`audio HTTP ${resp.status}`);
  const buf = await resp.arrayBuffer();
  assert.equal(Buffer.from(buf).subarray(0, 4).toString(), 'RIFF', 'not a WAV');
  return buf;
});

const engine = createEngine();
const sync = createBoardSync({ fetchBoard, loader, engine });
assert.equal(await sync.pollOnce(), 'offered');
assert.equal(engine.snapshot().board.version, v1);
console.log(`ok  initial board v${v1} loaded, clips: ${loader.cachedIds().length}`);

// ---- scenario 1: new version ready while switch is HELD ----
const a1 = await uploadWav(440, 'e2e-a1.wav');
const v2 = await publish([
  [{ label: '你好', audio: a1 }, { label: '早上好', audio: a1 }], // shared clip
  [{ label: '谢谢', audio: a1 }],
]);
engine.press(); // user holds the switch mid row-scan
assert.equal(engine.snapshot().phase, Phase.ROW_HELD);
assert.equal(await sync.pollOnce(), 'offered');
assert.equal(engine.snapshot().board.version, v1, 'held: old board must keep running');
assert.equal(engine.snapshot().pendingVersion, v2);
assert.equal(fetchCounts.get(a1), 1, 'shared clip downloaded exactly once');
console.log(`ok  v${v2} ready while held -> still on v${v1}, shared clip fetched once`);

engine.release(); // confirms a row on the OLD board
engine.press();
engine.release(); // confirms a card -> PLAYING
assert.equal(engine.snapshot().board.version, v1, 'old board still speaking');
engine.playEnded(); // playback done -> back at row scan, switch released
assert.equal(engine.snapshot().phase, Phase.ROW);
assert.equal(engine.snapshot().board.version, v2, 'swapped only after returning to row scan');
console.log(`ok  released -> selected on old board -> playback ended -> now on v${v2}`);

// ---- scenario 2: download failure keeps old board; retry fills the gap ----
const a2 = await uploadWav(550, 'e2e-a2.wav');
const v3 = await publish([[{ label: '喝水', audio: a1 }], [{ label: '休息', audio: a2 }]]);
broken.add(a2); // simulate network failure for the new clip
assert.equal(await sync.pollOnce(), 'incomplete');
assert.equal(engine.snapshot().board.version, v2, 'failed load: stay on old board');
assert.equal(engine.snapshot().pendingVersion, null);
console.log(`ok  v${v3} clip failed -> stayed on v${v2}`);

const before = fetchCounts.get(a1);
broken.delete(a2); // "network recovered"
assert.equal(await sync.pollOnce(), 'offered');
assert.equal(engine.snapshot().board.version, v3);
assert.equal(fetchCounts.get(a1), before, 'already-cached clip NOT re-downloaded');
assert.equal(fetchCounts.get(a2), 2, 'failed clip retried (1 fail + 1 success)');
console.log(`ok  retry fetched only the missing clip -> now on v${v3}`);

console.log('\nLIVE E2E: all scenarios passed');
