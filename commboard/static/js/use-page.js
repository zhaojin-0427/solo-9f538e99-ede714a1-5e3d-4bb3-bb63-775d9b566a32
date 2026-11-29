// DOM/audio adapter for the use (scanning) page.
import { createEngine, createAudioLoader, createBoardSync, Phase } from './scan-engine.js';

const params = new URLSearchParams(location.search);
const SCAN_MS = Math.max(300, Number(params.get('interval')) || 1200);
const POLL_MS = 4000;

const boardEl = document.getElementById('board');
const statusEl = document.getElementById('status');
const versionEl = document.getElementById('version');
const switchBtn = document.getElementById('switch');

const AudioCtx = window.AudioContext || window.webkitAudioContext;
const audioCtx = new AudioCtx();

// ---- audio download: fetch + decode (decode success == "playable") ----
async function fetchAudio(id) {
  const resp = await fetch(`/api/audio/${id}`);
  if (!resp.ok) throw new Error(`audio ${id}: HTTP ${resp.status}`);
  const raw = await resp.arrayBuffer();
  return audioCtx.decodeAudioData(raw); // resolves to an AudioBuffer
}

const loader = createAudioLoader(fetchAudio);

let speakingCard = null; // card object currently being spoken

const engine = createEngine({ onChange: render });

const sync = createBoardSync({
  fetchBoard: async () => {
    const resp = await fetch('/api/board', { cache: 'no-store' });
    if (resp.status === 404) return null;
    if (!resp.ok) throw new Error(`board: HTTP ${resp.status}`);
    return resp.json();
  },
  loader,
  engine,
});

setInterval(() => engine.tick(), SCAN_MS);
setInterval(() => { sync.pollOnce().catch(() => {}); }, POLL_MS);
sync.pollOnce().catch(() => {});

// ---- switch input: spacebar or the big on-screen button ----
let switchDown = false;

function pressSwitch() {
  if (switchDown) return;
  switchDown = true;
  audioCtx.resume();
  engine.press();
  renderSwitch();
}

function releaseSwitch() {
  if (!switchDown) return;
  switchDown = false;
  engine.release();
  renderSwitch();
}

window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || e.repeat) return;
  e.preventDefault();
  pressSwitch();
});
window.addEventListener('keyup', (e) => {
  if (e.code !== 'Space') return;
  e.preventDefault();
  releaseSwitch();
});
switchBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); pressSwitch(); });
window.addEventListener('pointerup', () => releaseSwitch());

// ---- playback ----
function speak(card) {
  const hit = loader.get(card.audio);
  if (!hit || hit.status !== 'ok') { engine.playEnded(); return; } // should not happen
  const src = audioCtx.createBufferSource();
  src.buffer = hit.data;
  src.connect(audioCtx.destination);
  src.onended = () => {
    speakingCard = null;
    engine.playEnded();
  };
  src.start();
}

// ---- rendering ----
const PHASE_TEXT = {
  [Phase.EMPTY]: '等待词板…',
  [Phase.ROW]: '选行中（按下停住）',
  [Phase.ROW_HELD]: '已停在这一行（松开选定）',
  [Phase.CARD]: '选词中（按下停住）',
  [Phase.CARD_HELD]: '已停在这张卡（松开选定）',
  [Phase.PLAYING]: '发声中…',
};

function renderSwitch() {
  switchBtn.classList.toggle('down', switchDown);
  switchBtn.textContent = switchDown ? '已按下…松开选定' : '按住停住 · 松开选定';
}

function render(s) {
  statusEl.textContent = PHASE_TEXT[s.phase] || s.phase;
  versionEl.textContent = s.board
    ? `词板 v${s.board.version}` + (s.pendingVersion != null ? ` · 新版 v${s.pendingVersion} 已就绪，回到选行后切换` : '')
    : (s.pendingVersion != null ? `词板 v${s.pendingVersion} 准备中` : '尚未发布词板');

  if (s.phase === Phase.PLAYING && s.selected && speakingCard !== s.selected) {
    speakingCard = s.selected;
    speak(s.selected);
  }

  boardEl.innerHTML = '';
  if (!s.board) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = '尚未发布词板，请先到编辑页制作。';
    boardEl.appendChild(p);
    return;
  }
  s.board.rows.forEach((row, ri) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'row';
    const onRow = ri === s.rowIndex;
    if ((s.phase === Phase.ROW || s.phase === Phase.ROW_HELD) && onRow) {
      rowEl.classList.add('hl');
      if (s.phase === Phase.ROW_HELD) rowEl.classList.add('held');
    }
    if ((s.phase === Phase.CARD || s.phase === Phase.CARD_HELD || s.phase === Phase.PLAYING) && onRow) {
      rowEl.classList.add('active');
    }
    row.forEach((card, ci) => {
      const el = document.createElement('div');
      el.className = 'card';
      el.textContent = card.label;
      const onCard = onRow && ci === s.cardIndex;
      if ((s.phase === Phase.CARD || s.phase === Phase.CARD_HELD) && onCard) {
        el.classList.add('hl');
        if (s.phase === Phase.CARD_HELD) el.classList.add('held');
      }
      if (s.phase === Phase.PLAYING && s.selected === card) el.classList.add('speaking');
      rowEl.appendChild(el);
    });
    boardEl.appendChild(rowEl);
  });
}

renderSwitch();
render(engine.snapshot());
