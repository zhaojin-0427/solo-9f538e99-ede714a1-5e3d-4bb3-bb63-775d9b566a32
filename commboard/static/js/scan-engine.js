// Pure scanning logic for the single-switch communication board.
// No DOM / no fetch here — the page adapter supplies timers, input events,
// audio playback and HTTP. This module is also loaded by the Node test suite.
//
// Switch model (spacebar simulates the switch):
//   press   -> freeze the moving highlight on the current item
//   release -> confirm the frozen item
//
// Scan cycle: ROW (rows auto-highlight) -> release picks a row ->
// CARD (cards in that row auto-highlight) -> release picks a card ->
// PLAYING (speak the card's recording) -> back to ROW.
//
// Board hot-swap rule: a fully-downloaded new board is only swapped in when
// the old board is back at row scanning AND the switch is released. While a
// swap is pending the old board keeps scanning and playing normally.

export const Phase = Object.freeze({
  EMPTY: 'EMPTY',          // no board loaded yet
  ROW: 'ROW',              // auto-cycling rows, switch released
  ROW_HELD: 'ROW_HELD',    // switch pressed while cycling rows (frozen)
  CARD: 'CARD',            // auto-cycling cards inside the chosen row
  CARD_HELD: 'CARD_HELD',  // switch pressed while cycling cards (frozen)
  PLAYING: 'PLAYING',      // speaking the chosen card
});

export function createEngine({ onChange } = {}) {
  let board = null;      // active board {version, rows}
  let pending = null;    // downloaded board waiting for a safe swap point
  let phase = Phase.EMPTY;
  let rowIndex = 0;
  let cardIndex = 0;
  let selected = null;   // card being spoken

  const snapshot = () => ({
    phase,
    rowIndex,
    cardIndex,
    selected,
    board,
    pendingVersion: pending ? pending.version : null,
  });
  const emit = () => { if (onChange) onChange(snapshot()); };

  // Safe swap point == back at row scanning with the switch released.
  // (ROW_HELD means the user is still holding the switch; CARD*/PLAYING
  // mean a selection is in progress.)
  const canSwap = () => phase === Phase.ROW || phase === Phase.EMPTY;

  function applyPending() {
    if (!pending || !canSwap()) return;
    board = pending;
    pending = null;
    phase = Phase.ROW;
    rowIndex = 0;
    cardIndex = 0;
    selected = null;
  }

  return {
    snapshot,

    tick() {
      if (!board) return;
      if (phase === Phase.ROW) {
        rowIndex = (rowIndex + 1) % board.rows.length;
      } else if (phase === Phase.CARD) {
        cardIndex = (cardIndex + 1) % board.rows[rowIndex].length;
      }
      emit();
    },

    press() {
      // Repeat presses are naturally ignored: only ROW/CARD react.
      if (phase === Phase.ROW) phase = Phase.ROW_HELD;
      else if (phase === Phase.CARD) phase = Phase.CARD_HELD;
      emit();
    },

    release() {
      if (phase === Phase.ROW_HELD) {
        phase = Phase.CARD;
        cardIndex = 0;
      } else if (phase === Phase.CARD_HELD) {
        selected = board.rows[rowIndex][cardIndex];
        phase = Phase.PLAYING;
      }
      emit();
    },

    playEnded() {
      if (phase !== Phase.PLAYING) return;
      selected = null;
      phase = Phase.ROW;
      rowIndex = 0;
      cardIndex = 0;
      applyPending(); // every path back to row scanning funnels through here
      emit();
    },

    // Offer a fully-downloaded board. Applies immediately only at a safe
    // swap point; otherwise it stays pending. Returns true if applied now.
    offerBoard(next) {
      if (board && next.version === board.version) return false;
      if (pending && next.version === pending.version) return false;
      pending = next;
      applyPending();
      emit();
      return pending === null;
    },
  };
}

// Downloads audio clips, keeping only one copy per id.
//  - multiple cards sharing a clip -> fetched once (ids are de-duped)
//  - already-cached clips are never re-downloaded
//  - failed clips are remembered as missing; the next ensure() retries
//    exactly those, so a retry "continues filling the gaps"
export function createAudioLoader(fetchAudio) {
  const cache = new Map();    // id -> {status:'ok', data} | {status:'error', error}
  const inflight = new Map(); // id -> Promise (dedupes concurrent downloads)

  async function ensure(ids) {
    const needed = [...new Set(ids)];
    await Promise.all(needed.map((id) => {
      const hit = cache.get(id);
      if (hit && hit.status === 'ok') return Promise.resolve();
      if (!inflight.has(id)) {
        inflight.set(id, Promise.resolve()
          .then(() => fetchAudio(id))
          .then((data) => { cache.set(id, { status: 'ok', data }); })
          .catch((error) => { cache.set(id, { status: 'error', error }); })
          .finally(() => { inflight.delete(id); }));
      }
      return inflight.get(id);
    }));
    return needed.every((id) => {
      const hit = cache.get(id);
      return hit && hit.status === 'ok';
    });
  }

  return {
    ensure,
    get: (id) => cache.get(id),
    cachedIds: () => [...cache.entries()]
      .filter(([, v]) => v.status === 'ok')
      .map(([k]) => k),
  };
}

// Polls for a newer board and drives the loader/engine:
//   new version -> download only the missing clips -> when ALL clips are
//   playable, offer the board to the engine (engine decides the swap moment).
//   Any failure leaves the old board untouched; the next poll retries just
//   the missing clips.
export function createBoardSync({ fetchBoard, loader, engine }) {
  let pulling = false;

  async function pollOnce() {
    if (pulling) return 'busy';
    pulling = true;
    try {
      let next;
      try {
        next = await fetchBoard(); // {version, rows} or null when none published
      } catch {
        return 'error'; // network failure: stay on the old board
      }
      if (!next) return 'none';
      const current = engine.snapshot().board;
      if (current && current.version === next.version) return 'same';
      const ids = next.rows.flat().map((card) => card.audio);
      const complete = await loader.ensure(ids);
      if (!complete) return 'incomplete'; // keep old board; retry fills gaps
      engine.offerBoard(next);
      return 'offered';
    } finally {
      pulling = false;
    }
  }

  return { pollOnce };
}
