// Whether each app answers: System → Status's connections. Asked at most every 30 seconds, however many pages are open.

const KEPT = 30000;
/**
 * How old (ms) the last answers may be to be given while they're asked again: an app that doesn't answer keeps no page
 * waiting, and the page asks again in a moment. (`isFresh`: whoever wants the new ones waits.)
 */
const GOOD_MEANWHILE = 600000;
/** An app that takes longer (ms) doesn't answer: the page doesn't wait for it. */
const PATIENCE = 5000;

/**
 * { store (settings.mjs), svc (services.mjs), mqtt (mqtt.mjs), bazarr (its API), hasBazarr(), client() (the download
 *   client, or null), now }.
 * Returns { list({ isFresh }), forget() (asked anew next time) }. `list()` resolves to [{ name, configured, ok (true,
 * false, or null when it isn't set up), version or detail (what's wrong), where (its address) }].
 */
export function connectionChecks({ store, svc, mqtt, bazarr, hasBazarr, client, now }) {
  let last = { at: 0, list: [] };
  let asking = null;

  async function list({ isFresh = false } = {}) {
    const age = now() - last.at;
    if (age < KEPT) return last.list;
    // Asked by two pages at once: the same answer
    const answers = asking ?? askAgain();
    if (isFresh || age >= GOOD_MEANWHILE) return answers;
    answers.catch(() => {});
    return last.list;
  }

  async function askAgain() {
    const mine = askAll();
    asking = mine;
    try {
      const answers = await mine;
      // (not when the settings changed meanwhile: it's about the old ones)
      if (asking === mine) last = { at: now(), list: answers };
      return answers;
    } finally {
      if (asking === mine) asking = null;
    }
  }

  async function askAll() {
    const c = store.connections();
    const { jellyfin } = svc.current();
    const dc = client();
    return Promise.all([
      ask('Seerr', !!c.seerr, async () => (await svc.seerr.get('/api/v1/status'))?.version, c.seerr?.url),
      ask('Jellyfin', !!jellyfin, async () => (await svc.jellyfin.get('/System/Info'))?.Version, jellyfin?.base),
      ...instances('Sonarr', svc.sonarrs),
      ...instances('Radarr', svc.radarrs),
      ask('Bazarr', hasBazarr(), bazarrVersion, c.bazarr?.url),
      ask(dc?.name ?? 'Download client', !!dc, async () => String(await dc.test()), hostOf(c.downloadClient)),
      ask('MQTT', mqtt.configured(), brokerThere, c.mqtt ? `${c.mqtt.host}:${c.mqtt.port}` : undefined),
    ]);
  }

  /** Each Sonarr or Radarr instance Seerr knows (a 4K one too), on its own row. */
  function instances(kind, read) {
    let apps = [];
    try {
      apps = read();
    } catch {
      // Seerr's settings not read yet: not set up
    }
    if (!apps.length) return [ask(kind, false)];
    return apps.map(async (app) => {
      const version = async () => (await app.get('/api/v3/system/status'))?.version;
      const answer = await ask(app.name, true, version, app.base);
      return { ...answer, fromSeerr: true, ...(app.is4k ? { is4k: true } : {}) };
    });
  }

  const bazarrVersion = async () => (await bazarr.get('/api/system/status'))?.data?.bazarr_version;
  const hostOf = (dc) => (dc ? new URL(dc.url).host : undefined);

  async function brokerThere() {
    if (!mqtt.connected()) throw new Error('not connected to the broker');
  }

  return {
    list,
    forget() {
      last = { at: 0, list: [] };
      asking = null;
    },
  };
}

async function ask(name, configured, readVersion, where) {
  if (!configured) return { name, configured: false, ok: null, detail: 'not set up' };
  let timer;
  const tooLong = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error(`no answer in ${PATIENCE / 1000} seconds`)), PATIENCE);
  });
  try {
    const version = await Promise.race([readVersion(), tooLong]);
    return { name, configured: true, ok: true, version: version ?? undefined, where };
  } catch (error) {
    return { name, configured: true, ok: false, detail: error.message, where };
  } finally {
    clearTimeout(timer);
  }
}
