// The apps' APIs: JSON over HTTP. Radarr, Sonarr and Seerr take their key in X-Api-Key, Jellyfin in its Authorization
// header. An error names the app, the method and the path (never the key, never the query). Where the app is and its
// key can change (they're read from Seerr's settings): `target()` gives them at each call, and a refusal (401/403) asks
// `onRefused()` to read them again, then tries once more.

/** The header Jellyfin takes its key in. */
export const jellyfinAuth = (key) =>
  `MediaBrowser Client="Courierr", Device="Courierr", DeviceId="courierr", Version="1", Token="${key}"`;

/**
 * `called`: the app's name, or a function giving it (an instance's name can change in Seerr's settings);
 * `target()` → { base, key } (or null while it isn't known); `auth`: 'x-api-key' or 'jellyfin'.
 * Returns { name, get, post, put, del } (each resolves to the parsed JSON, or null for an empty body).
 */
export function api(
  called,
  target,
  {
    auth = 'x-api-key',
    timeout = 20000,
    onRefused = null,
    unknown = "where it is isn't known yet (Seerr's settings)",
  } = {},
) {
  const nameOf = () => (typeof called === 'function' ? called() : called);
  const headers = (key) => (auth === 'jellyfin' ? { Authorization: jellyfinAuth(key) } : { 'X-Api-Key': key });
  const failure = (message, status) => Object.assign(new Error(message), { status });

  async function once(method, path, body) {
    const t = typeof target === 'function' ? target() : target;
    const name = nameOf();
    if (!t?.base) throw failure(`${name}: ${unknown}`, 0);
    let response;
    try {
      response = await fetch(t.base + path, {
        method,
        headers: { ...headers(t.key ?? ''), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
    } catch (error) {
      throw failure(`${name} doesn't answer (${error.cause?.code ?? error.name})`, 0);
    }
    const text = await response.text();
    const asked = `${name} ${method} ${path.split('?')[0]}`;
    if (!response.ok) throw failure(`${asked}: ${response.status}`, response.status);
    try {
      return text ? JSON.parse(text) : null;
    } catch {
      throw failure(`${asked}: not JSON`, response.status);
    }
  }

  async function call(method, path, body) {
    try {
      return await once(method, path, body);
    } catch (error) {
      if (!onRefused || ![0, 401, 403].includes(error.status) || !(await onRefused(error))) throw error;
      return once(method, path, body);
    }
  }

  return {
    get name() {
      return nameOf();
    },
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body ?? {}),
    put: (path, body) => call('PUT', path, body),
    del: (path) => call('DELETE', path),
  };
}
