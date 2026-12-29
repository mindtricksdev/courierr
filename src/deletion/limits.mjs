// Never many removals at once: at most CAP within WINDOW, and each spaced out from the one before.
import { Held } from './errors.mjs';
import { CAP } from './state.mjs';

const PACE_MS = 5000;

/** { state (state.mjs), stopper (stopper.mjs), now } → { allow(entry, count), pace() }. */
export function removalLimits({ state, stopper, now }) {
  let lastRemoval = state.removals.at(-1) ?? 0;
  let turn = Promise.resolve();
  return {
    /**
     * Before anything is removed: `count` more removals (one per instance) within the cap, else throws Held.
     * `entry.confirmed`: a person confirmed it on the page. They're counted at once, before any wait, so checks running
     * side by side can't all pass the cap.
     */
    allow(entry, count) {
      state.forgetOldRemovals();
      if (!entry.confirmed && state.removals.length + count > CAP)
        throw new Held(`more than ${CAP} removals within an hour`);
      const t = now();
      for (let i = 0; i < count; i++) state.removals.push(t);
      state.save();
    },

    /** Resolves when the next removal may go: PACE_MS after the one before, one after another. */
    pace() {
      const mine = turn.then(async () => {
        await stopper.wait(lastRemoval + PACE_MS - now());
        lastRemoval = now();
      });
      turn = mine.catch(() => {});
      return mine;
    },
  };
}
