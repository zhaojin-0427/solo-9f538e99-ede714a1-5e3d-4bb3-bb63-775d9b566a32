// Node test suite for the pure scanning logic (no browser needed).
// Run: node --test tests/test_scan_engine.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createEngine,
  createAudioLoader,
  createBoardSync,
  Phase,
} from '../commboard/static/js/scan-engine.js';

const board = (version, rows) => ({ version, rows });
const demoRows = () => [
  [{ label: 'a1', audio: 'A' }, { label: 'a2', audio: 'A' }], // shared clip A
  [{ label: 'b1', audio: 'B' }, { label: 'b2', audio: 'C' }],
  [{ label: 'c1', audio: 'D' }],
];

function startedEngine(rows = demoRows()) {
  const engine = createEngine();
  engine.offerBoard(board(1, rows)); // EMPTY -> applies immediately
  return engine;
}

test('full scan cycle: row scan -> hold -> pick row -> card scan -> pick card -> speak -> back to rows', () => {
  const e = startedEngine();
  assert.equal(e.snapshot().phase, Phase.ROW);

  e.tick();
  assert.equal(e.snapshot().rowIndex, 1);

  e.press(); // freeze on row 1
  assert.equal(e.snapshot().phase, Phase.ROW_HELD);
  e.tick(); // frozen: highlight must not move
  assert.equal(e.snapshot().rowIndex, 1);

  e.release(); // confirm row -> scan its cards
  assert.equal(e.snapshot().phase, Phase.CARD);
  e.tick();
  assert.equal(e.snapshot().cardIndex, 1);

  e.press();
  assert.equal(e.snapshot().phase, Phase.CARD_HELD);
  e.release(); // confirm card -> speak
  const s = e.snapshot();
  assert.equal(s.phase, Phase.PLAYING);
  assert.deepEqual(s.selected, { label: 'b2', audio: 'C' });

  e.playEnded(); // recording finished -> back to row scanning
  const after = e.snapshot();
  assert.equal(after.phase, Phase.ROW);
  assert.equal(after.rowIndex, 0);
});

test('key repeat and stray releases are ignored', () => {
  const e = startedEngine();
  e.press();
  e.press(); // repeat while held
  assert.equal(e.snapshot().phase, Phase.ROW_HELD);
  e.release();
  e.release(); // stray release
  assert.equal(e.snapshot().phase, Phase.CARD);
});

test('new board ready while switch HELD: no swap until back at row scan and released', () => {
  const e = startedEngine();
  e.press(); // hold the switch during row scan
  assert.equal(e.snapshot().phase, Phase.ROW_HELD);

  const applied = e.offerBoard(board(2, demoRows())); // new version fully downloaded
  assert.equal(applied, false);
  assert.equal(e.snapshot().board.version, 1, 'old board keeps running while held');
  assert.equal(e.snapshot().pendingVersion, 2);

  e.release(); // released -> confirms the row (still old board)
  assert.equal(e.snapshot().phase, Phase.CARD);
  assert.equal(e.snapshot().board.version, 1);

  e.press();
  e.release(); // pick a card on the OLD board
  assert.equal(e.snapshot().phase, Phase.PLAYING);
  assert.equal(e.snapshot().board.version, 1, 'old board still speaking');

  e.playEnded(); // back at row scan, switch released -> swap now
  const s = e.snapshot();
  assert.equal(s.phase, Phase.ROW);
  assert.equal(s.board.version, 2);
  assert.equal(s.pendingVersion, null);
  assert.equal(s.rowIndex, 0);
});

test('pending board does not swap mid card-scan either', () => {
  const e = startedEngine();
  e.press();
  e.release(); // into CARD
  e.offerBoard(board(2, demoRows()));
  assert.equal(e.snapshot().board.version, 1);
  e.playEnded(); // not PLAYING -> no-op
  assert.equal(e.snapshot().phase, Phase.CARD);
  e.press();
  e.release(); // -> PLAYING
  e.playEnded(); // -> ROW -> swap
  assert.equal(e.snapshot().board.version, 2);
});

test('idle at row scan: new board swaps immediately', () => {
  const e = startedEngine();
  const applied = e.offerBoard(board(2, demoRows()));
  assert.equal(applied, true);
  assert.equal(e.snapshot().board.version, 2);
});

test('loader: shared clip fetched once, cached clips never re-fetched', async () => {
  const calls = [];
  const loader = createAudioLoader(async (id) => {
    calls.push(id);
    return `data:${id}`;
  });
  const ids = demoRows().flat().map((c) => c.audio); // A,A,B,C,D
  assert.equal(await loader.ensure(ids), true);
  assert.deepEqual([...calls].sort(), ['A', 'B', 'C', 'D']);

  // new board reuses A and adds E -> only E is downloaded
  assert.equal(await loader.ensure(['A', 'E']), true);
  assert.deepEqual(calls.filter((c) => c === 'A').length, 1);
  assert.deepEqual(calls.filter((c) => c === 'E').length, 1);
});

test('loader: failure keeps old board; retry downloads only the missing clips', async () => {
  let fail = new Set(['C']);
  const calls = [];
  const loader = createAudioLoader(async (id) => {
    calls.push(id);
    if (fail.has(id)) throw new Error(`boom ${id}`);
    return `data:${id}`;
  });
  const engine = startedEngine();
  const next = board(2, demoRows());
  const sync = createBoardSync({ fetchBoard: async () => next, loader, engine });

  assert.equal(await sync.pollOnce(), 'incomplete');
  assert.equal(engine.snapshot().board.version, 1, 'old board stays active');
  assert.equal(engine.snapshot().pendingVersion, null, 'nothing offered yet');

  fail = new Set(); // "network recovered"
  calls.length = 0;
  assert.equal(await sync.pollOnce(), 'offered');
  assert.deepEqual(calls, ['C'], 'retry fetched only the missing clip');
  assert.equal(engine.snapshot().board.version, 2, 'idle at ROW -> swapped');
});

test('sync: board fetch failure leaves old board untouched', async () => {
  const loader = createAudioLoader(async () => 'x');
  const engine = startedEngine();
  const sync = createBoardSync({
    fetchBoard: async () => { throw new Error('network down'); },
    loader,
    engine,
  });
  assert.equal(await sync.pollOnce(), 'error');
  assert.equal(engine.snapshot().board.version, 1);
});

test('sync: held switch + ready new board via full poll path', async () => {
  const loader = createAudioLoader(async (id) => `data:${id}`);
  const engine = startedEngine();
  const sync = createBoardSync({
    fetchBoard: async () => board(2, demoRows()),
    loader,
    engine,
  });

  engine.press(); // user is holding the switch
  assert.equal(await sync.pollOnce(), 'offered');
  assert.equal(engine.snapshot().board.version, 1, 'still old board while held');
  assert.equal(engine.snapshot().pendingVersion, 2);

  engine.release(); // confirms row on old board
  engine.press();
  engine.release(); // confirms card
  engine.playEnded(); // back to rows, released -> swap
  assert.equal(engine.snapshot().board.version, 2);
});

test('sync: same version is a no-op; nothing published -> none', async () => {
  const loader = createAudioLoader(async () => 'x');
  const engine = startedEngine();
  let current = board(1, demoRows());
  const sync = createBoardSync({ fetchBoard: async () => current, loader, engine });
  assert.equal(await sync.pollOnce(), 'same');

  current = null;
  const sync2 = createBoardSync({ fetchBoard: async () => current, loader, engine });
  assert.equal(await sync2.pollOnce(), 'none');
});
