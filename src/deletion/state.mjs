// What the deletions remember, in a file (deletions.json): a stop loses nothing, a restart doesn't reset the count.
import { readFileSync } from 'node:fs';
import { saveJson } from '../files.mjs';

/** At most CAP removals (movies, shows; the Seerr entry goes with each) within WINDOW without a person confirming. */
export const CAP = 5;
export const WINDOW = 3600000;

/**
 * { file (null: nothing is kept), log, now } → {
 *   queued     gone from the library, not in a check yet: id → its record, `at` when it went,
 *   pending    the checks in hand: id → { id, kind, key, items, at, confirmed },
 *   held       the checks waiting for a person to confirm: id → the check, `heldAt`,
 *   removals   when the last ones happened (ms, oldest first),
 *   left       what the last run left in `pending` and `queued`, as lists,
 *   heldToldAt when the message about the held ones was sent (ms; 0: not),
 *   forgetOldRemovals(), save() }.
 */
export function deletionState({ file, log, now }) {
  const state = {
    queued: new Map(),
    pending: new Map(),
    held: new Map(),
    removals: [],
    left: { pending: [], queued: [] },
    heldToldAt: 0,

    /** Drops the removals too old to count. */
    forgetOldRemovals() {
      const { removals } = state;
      const t = now();
      while (removals.length && t - removals[0] > WINDOW) removals.shift();
    },

    save() {
      if (!file) return;
      try {
        state.forgetOldRemovals();
        saveJson(file, {
          pending: [...state.pending.values()],
          queued: [...state.queued.values()],
          held: [...state.held.values()],
          removals: state.removals,
          heldToldAt: state.heldToldAt,
        });
      } catch (error) {
        log(`deletions: can't keep the checks in hand in ${file} (${error.message})`);
      }
    },
  };
  if (file) load();
  return state;

  /** Read at once, before anything is saved: a save before resume() keeps what the last run left. */
  function load() {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      state.left.pending = saved.pending ?? [];
      state.left.queued = saved.queued ?? [];
      for (const entry of saved.held ?? []) state.held.set(entry.id, entry);
      const recent = (saved.removals ?? []).filter((t) => Number.isFinite(t) && now() - t <= WINDOW);
      state.removals.push(...recent.sort((a, b) => a - b));
      // (not kept before 3.13: they count as told)
      state.heldToldAt = saved.heldToldAt ?? Math.max(0, ...[...state.held.values()].map((entry) => entry.heldAt || 0));
    } catch (error) {
      if (error.code !== 'ENOENT') log(`deletions: ${file} can't be read (${error.message}): no checks to resume`);
    }
    for (const entry of state.left.pending) state.pending.set(entry.id, entry);
    for (const record of state.left.queued) state.queued.set(record.id, record);
  }
}
