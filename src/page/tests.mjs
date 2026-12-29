// The Test buttons: does this connection work, as it would be saved (a masked secret is the saved one, for the same
// address only)?
import { randomBytes } from 'node:crypto';
import { api } from '../api.mjs';
import { AuthError } from '../auth.mjs';
import { bazarrApi } from '../bazarr.mjs';
import { CLIENTS, downloadClient } from '../downloadclient.mjs';
import { mqttProbe, REFUSED } from '../mqtt.mjs';

const TIMEOUT = 15000;

/** Each connection's test: takes it as settings.mjs's connections() gives it, resolves to what to say, or throws. */
export const TESTS = {
  async seerr(c) {
    if (!c) throw new Error('Seerr: its URL and API key are needed');
    const seerr = api('Seerr', { base: c.url, key: c.key }, { timeout: TIMEOUT });
    const status = await seerr.get('/api/v1/status').catch(() => null);
    let jellyfin;
    try {
      jellyfin = await seerr.get('/api/v1/settings/jellyfin');
    } catch (error) {
      if (error.status === 401 || error.status === 403) throw new Error('Seerr refused the API key', { cause: error });
      throw error;
    }
    if (!jellyfin?.ip)
      throw new Error(
        'Seerr answers, but has no Jellyfin server set up: ' +
          'Courierr finds Jellyfin through it (and you sign in with Jellyfin)',
      );
    const at = jellyfin.port ? `${jellyfin.ip}:${jellyfin.port}` : jellyfin.ip;
    return `${named('Seerr', status?.version)} answers; Jellyfin is at ${at}`;
  },

  async bazarr(c) {
    if (!c) throw new Error('Bazarr: its URL is needed');
    const status = await bazarrApi({ conn: () => c, timeout: TIMEOUT }).get('/api/system/status');
    return `${named('Bazarr', status?.data?.bazarr_version)} answers`;
  },

  async mqtt(c) {
    if (!c) throw new Error('MQTT: the URL is needed');
    const code = await mqttProbe({ ...c, clientId: `courierr-test-${randomBytes(3).toString('hex')}` });
    if (code) throw new Error(`the broker said: ${REFUSED[code] ?? `refused (${code})`}`);
    return `Logged in to ${c.host}:${c.port}${c.username ? ` as ${c.username}` : ''}`;
  },

  async downloadClient(c) {
    if (!c) throw new Error('pick a download client');
    return `${CLIENTS[c.type]} answers (${await downloadClient(c).test()})`;
  },
};

const named = (app, version) => (version ? `${app} ${version}` : app);

/** Tests what the page sent for one of them, before it's saved: { ok, message }, or an AuthError the page shows. */
export async function testGiven(store, kind, value) {
  if (!Object.hasOwn(TESTS, kind)) throw new AuthError(400, `nothing to test called "${kind}"`);
  try {
    return { ok: true, message: await TESTS[kind](store.candidate(kind, value)) };
  } catch (error) {
    throw new AuthError(400, error.message);
  }
}
