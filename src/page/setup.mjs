// The first start. With Seerr's config folder mounted, Courierr connects by itself (../auto.mjs) and there's only the
// sign-in. Without it nobody can sign in yet (Jellyfin, which checks the password, is found through Seerr): the page
// offers a setup that asks for a one-time token, printed in Courierr's log (`docker logs courierr`): only someone who
// runs the container can read it, whatever address they come from. The setup can only save connections, and closes for
// good once Seerr answers with a Jellyfin server; from then on, sign in.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { AuthError } from '../auth.mjs';
import { CLIENTS } from '../downloadclient.mjs';
import { TESTS, testGiven } from './tests.mjs';

const CONNECTIONS = ['seerr', 'bazarr', 'downloadClient', 'mqtt'];

/**
 * { store, svc, gate (auth.mjs's: wrong tokens count as wrong passwords do), find() (discover.mjs), log }.
 * Returns { api (its requests, open to anyone with the token), isOpen(), token(), notice() (says the token in the
 * log) }.
 */
export function firstSetup({ store, svc, gate, find, log }) {
  let token = null;
  const isOpen = () => !store.connections().seerr;

  function notice() {
    if (!isOpen()) {
      token = null;
      return;
    }
    token ??= randomBytes(16).toString('hex');
    log(`setup: Seerr isn't set up yet. Open Courierr's page and enter this setup token: ${token}`);
  }

  function isToken(given) {
    const a = Buffer.from(String(given ?? '').trim());
    const b = Buffer.from(token ?? '');
    return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  }

  function check(body, ip) {
    if (!isOpen()) throw new AuthError(409, 'Courierr is already set up: sign in');
    gate.guard(ip);
    if (isToken(body?.token)) return;
    gate.failed(ip);
    throw new AuthError(401, 'Wrong setup token (docker logs courierr shows it)');
  }

  /** What answered on the usual names (private addresses only, no key sent), for what isn't set already. */
  async function offers(view) {
    let found = {};
    try {
      found = await find();
    } catch (error) {
      log(`setup: looking for the apps failed (${error.message})`);
    }
    // Seerr and Bazarr are there even when only their key is set
    const isSet = (k) => (k === 'seerr' || k === 'bazarr' ? !!view[k]?.url : !!view[k]);
    const offer = Object.fromEntries(CONNECTIONS.map((k) => [k, isSet(k) ? null : (found?.[k] ?? null)]));
    const said = CONNECTIONS.filter((k) => offer[k]).map((k) => `${k} at ${offer[k].url}`);
    log(
      said.length
        ? `setup: found ${said.join(', ')} (confirm on the page)`
        : 'setup: nothing found on the usual names: set it up by hand',
    );
    return offer;
  }

  /** The settings the setup may change: the connections, and the two public addresses. */
  function settingsFrom(body) {
    const next = {};
    for (const k of CONNECTIONS) if (body[k] !== undefined) next[k] = body[k];
    if (body.general) {
      const { seerrPublicUrl, jellyfinPublicUrl } = body.general;
      next.general = { seerrPublicUrl, jellyfinPublicUrl };
    }
    return next;
  }

  const api = {
    // The token is right: what can be set (the environment's values locked), and what was found, to confirm in one step
    'POST /api/v1/setup/check': async ({ body, ip }) => {
      check(body, ip);
      const view = store.view();
      return { ...view, clientTypes: CLIENTS, found: await offers(view) };
    },

    'POST /api/v1/setup/test': ({ body, ip }) => {
      check(body, ip);
      return testGiven(store, body.kind, body.value);
    },

    // Saves what was given (Seerr first: it must answer with a Jellyfin server), and the setup closes
    'POST /api/v1/setup': async ({ body, ip }) => {
      check(body, ip);
      const next = settingsFrom(body);
      try {
        await TESTS.seerr(store.candidate('seerr', next.seerr ?? store.view().seerr));
        store.save(next);
      } catch (error) {
        throw new AuthError(400, error.message);
      }
      token = null;
      log(`setup: done from ${ip || 'somewhere'}: sign in with a Jellyfin administrator`);
      await svc.refresh();
      return { ok: true };
    },
  };

  return { api, isOpen, token: () => token, notice };
}
