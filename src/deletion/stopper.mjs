// Ends the waits of the checks in hand when Courierr stops.
import { Stopped } from './errors.mjs';

/** `sleep(ms)`: how to wait (tests give their own). Returns { stop(), wait(ms, sleepFor) }. */
export function stopSwitch(sleep) {
  let stopping = false;
  let wake;
  const stopped = new Promise((resolve) => (wake = resolve));
  return {
    stop() {
      stopping = true;
      wake();
    },
    /** Waits `ms` (not at all when it's 0 or less); throws Stopped once Courierr stops. */
    async wait(ms, sleepFor = sleep) {
      if (ms > 0 && !stopping) await Promise.race([sleepFor(ms), stopped]);
      if (stopping) throw new Stopped('stopped');
    },
  };
}
