// Transmission's RPC (TRANSMISSION_URL: http://user:password@transmission:9091, its RPC at /transmission/rpc): the
// torrents and their files, its download folder, and removing a torrent with its data. Its CSRF guard answers 409 with
// the session id to use; that's taken and the call made again.

/** `url`: http://user:password@host:9091 (a path other than /transmission/rpc may be given). */
export function transmissionApi(url, { timeout = 30000 } = {}) {
  const u = new URL(url);
  const auth = u.username ? `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}` : null;
  const rpc = `${u.protocol}//${u.host}${u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '/transmission/rpc'}`;
  let session = '';

  async function call(method, args = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try {
        r = await fetch(rpc, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Transmission-Session-Id': session, ...(auth ? { Authorization: auth } : {}) },
          body: JSON.stringify({ method, arguments: args }),
          signal: AbortSignal.timeout(timeout),
        });
      } catch (error) {
        throw new Error(`Transmission doesn't answer (${error.cause?.code ?? error.name})`);
      }
      if (r.status === 409) {
        session = r.headers.get('x-transmission-session-id') ?? '';
        continue;
      }
      if (!r.ok) throw new Error(`Transmission ${method}: ${r.status}`);
      const body = await r.json();
      if (body.result !== 'success') throw new Error(`Transmission ${method}: ${body.result}`);
      return body.arguments ?? {};
    }
    throw new Error(`Transmission ${method}: no session`);
  }

  return {
    /** Every torrent: id, hashString, name, status (0 stopped), isFinished, percentDone, downloadDir, doneDate, addedDate, sizeWhenDone, error, files [{ name, length }]. */
    torrents: async () => (await call('torrent-get', { fields: ['id', 'hashString', 'name', 'status', 'isFinished', 'percentDone', 'downloadDir', 'doneDate', 'addedDate', 'sizeWhenDone', 'error', 'errorString', 'files'] })).torrents ?? [],
    /** Its download folder (download-dir). */
    downloadDir: async () => (await call('session-get', { fields: ['download-dir'] }))['download-dir'],
    /** Removes a torrent and its data. */
    remove: (hash) => call('torrent-remove', { ids: [hash], 'delete-local-data': true }),
  };
}
