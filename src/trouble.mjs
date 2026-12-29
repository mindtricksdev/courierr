// What to say when another app isn't there. One that doesn't answer is usually starting or updating, and is back within
// a minute or two: it's asked again every 30 s and said only once it has lasted 5 minutes. Anything else (a refused
// key, a missing setting) is said at once. Each is said once, until it works again.

const PATIENCE = 5 * 60000;
const SOON = 30000;
const LATER = 10 * 60000;

/** An app that isn't there now (no answer, or a 5xx while it starts), not one that said no. */
const away = (error) => error?.status === 0 || error?.status >= 500;

/** Several apps' failures ([{ error (its message), status }]) as one error: `text`, or their messages. */
export const together = (failed, text = failed.map((x) => x.error).join('; ')) =>
  Object.assign(new Error(text), failed.every(away) ? { status: 0 } : {});

/** { name (what the log lines start with), log, now }: one app's trouble, or one job's. */
export function trouble({ name, log, now }) {
  let since = null;
  let said = null;
  return {
    /** It failed: true while it isn't said yet (it may well pass by itself). */
    failed(error) {
      since ??= now();
      if (away(error) && now() - since < PATIENCE) return said === null;
      if (said !== error.message) log(`${name}: ${error.message}`);
      said = error.message;
      return false;
    },
    ok() {
      if (said !== null) log(`${name}: works again`);
      since = said = null;
    },
    /** What's wrong, once it's said; else null. */
    problem: () => said,
    failing: () => since !== null,
    /** How long until the next try. */
    retryIn: () => (said === null ? SOON : LATER),
  };
}

/**
 * A job done in rounds: `run()` every `every` ms (the first after `first` ms), sooner after a failure.
 * Returns { tick() (a round now, resolving to its error or null), start(), stop(), lastOk(), problem() }.
 */
export function rounds({ name, run, every, first = 0, log, now }) {
  const wrong = trouble({ name, log, now });
  let timer = null;
  let on = false;
  let lastOk = 0;
  const next = (ms) => {
    clearTimeout(timer);
    if (!on) return;
    timer = setTimeout(tick, ms);
    timer.unref?.();
  };
  async function tick() {
    let error = null;
    try {
      await run();
      lastOk = now();
      wrong.ok();
    } catch (e) {
      error = e;
      wrong.failed(error);
    }
    next(error ? wrong.retryIn() : every);
    return error;
  }
  return {
    tick,
    start() {
      on = true;
      if (first) next(first);
      else tick();
    },
    stop() {
      on = false;
      clearTimeout(timer);
    },
    lastOk: () => lastOk,
    problem: wrong.problem,
  };
}
