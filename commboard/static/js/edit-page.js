// Caregiver editor: arrange rows/cards, upload or reuse WAV clips, publish.
const rowsEl = document.getElementById('rows');
const msgEl = document.getElementById('msg');

let rows = [];          // [[{label, audio}], ...]
let audios = [];        // library from /api/audios
let previewAudio = null;

function say(text, ok = true) {
  msgEl.textContent = text;
  msgEl.className = ok ? 'ok' : 'err';
}

async function load() {
  const [boardResp, audiosResp] = await Promise.all([
    fetch('/api/board', { cache: 'no-store' }),
    fetch('/api/audios', { cache: 'no-store' }),
  ]);
  audios = (await audiosResp.json()).audios || [];
  if (boardResp.ok) {
    const board = await boardResp.json();
    rows = board.rows.map((row) => row.map((c) => ({ ...c })));
    say(`已载入当前词板 v${board.version}`);
  } else {
    rows = [[{ label: '', audio: '' }]];
    say('还没有已发布的词板，从空白开始。');
  }
  render();
}

function audioName(id) {
  const a = audios.find((x) => x.id === id);
  return a ? a.name : '';
}

function preview(id) {
  if (!id) return;
  if (previewAudio) previewAudio.pause();
  previewAudio = new Audio(`/api/audio/${id}`);
  previewAudio.play();
}

async function upload(file) {
  const fd = new FormData();
  fd.append('file', file);
  const resp = await fetch('/api/audio', { method: 'POST', body: fd });
  const data = await resp.json();
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  if (!audios.some((a) => a.id === data.id)) {
    audios.unshift({ id: data.id, name: file.name, size: file.size });
  }
  return data.id;
}

async function publish() {
  const payload = {
    rows: rows.map((row) => row.map((c) => ({ label: c.label.trim(), audio: c.audio }))),
  };
  const resp = await fetch('/api/board', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await resp.json();
  if (!resp.ok) {
    say(`发布失败：${data.error || resp.status}`, false);
    return;
  }
  say(`已发布 v${data.version}，使用页会在回到选行后自动切换。`);
}

function render() {
  rowsEl.innerHTML = '';
  rows.forEach((row, ri) => {
    const rowEl = document.createElement('div');
    rowEl.className = 'edit-row';

    const rowTools = document.createElement('div');
    rowTools.className = 'row-tools';
    rowTools.innerHTML = `<span>第 ${ri + 1} 行</span>`;
    const up = button('↑', () => { if (ri > 0) { [rows[ri - 1], rows[ri]] = [rows[ri], rows[ri - 1]]; render(); } });
    const down = button('↓', () => { if (ri < rows.length - 1) { [rows[ri + 1], rows[ri]] = [rows[ri], rows[ri + 1]]; render(); } });
    const delRow = button('删行', () => { rows.splice(ri, 1); render(); });
    const addCard = button('+ 词卡', () => { row.push({ label: '', audio: '' }); render(); });
    rowTools.append(up, down, delRow, addCard);
    rowEl.appendChild(rowTools);

    const cardsEl = document.createElement('div');
    cardsEl.className = 'edit-cards';
    row.forEach((card, ci) => {
      cardsEl.appendChild(cardEditor(card, ri, ci));
    });
    rowEl.appendChild(cardsEl);
    rowsEl.appendChild(rowEl);
  });
}

function button(text, onclick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.addEventListener('click', onclick);
  return b;
}

function cardEditor(card, ri, ci) {
  const el = document.createElement('div');
  el.className = 'edit-card';

  const label = document.createElement('input');
  label.placeholder = '词语';
  label.maxLength = 40;
  label.value = card.label;
  label.addEventListener('input', () => { card.label = label.value; });

  const select = document.createElement('select');
  const empty = document.createElement('option');
  empty.value = '';
  empty.textContent = '（选择录音）';
  select.appendChild(empty);
  audios.forEach((a) => {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = a.name;
    select.appendChild(opt);
  });
  select.value = card.audio;
  select.addEventListener('change', () => { card.audio = select.value; });

  const file = document.createElement('input');
  file.type = 'file';
  file.accept = '.wav,audio/wav';
  file.addEventListener('change', async () => {
    if (!file.files.length) return;
    try {
      card.audio = await upload(file.files[0]);
      say(`已上传「${file.files[0].name}」`);
      render();
    } catch (err) {
      say(`上传失败：${err.message}`, false);
    }
  });

  const tools = document.createElement('div');
  tools.className = 'card-tools';
  tools.append(
    button('▶', () => preview(card.audio)),
    button('←', () => { if (ci > 0) { [rows[ri][ci - 1], rows[ri][ci]] = [rows[ri][ci], rows[ri][ci - 1]]; render(); } }),
    button('→', () => { if (ci < rows[ri].length - 1) { [rows[ri][ci + 1], rows[ri][ci]] = [rows[ri][ci], rows[ri][ci + 1]]; render(); } }),
    button('✕', () => { rows[ri].splice(ci, 1); render(); }),
  );

  el.append(label, select, file, tools);
  return el;
}

document.getElementById('add-row').addEventListener('click', () => {
  rows.push([{ label: '', audio: '' }]);
  render();
});
document.getElementById('publish').addEventListener('click', publish);

load().catch((err) => say(`载入失败：${err.message}`, false));
