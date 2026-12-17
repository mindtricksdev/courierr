// Transmission's RPC (http://transmission:9091/transmission/rpc): its login (USER/PASS of the transmission service),
// and the session id it hands out with a 409 on the first call. Only what the arr sensors need: how many torrents.

export function transmission({ url, user, pass, timeout = 15000 }) {
  let session = '';
  const auth = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;

  async function call(method, args = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try {
        r = await fetch(url, {
          method: 'POST',
          headers: { Authorization: auth, 'X-Transmission-Session-Id': session, 'Content-Type': 'application/json' },
          body: JSON.stringify({ method, arguments: args }),
          signal: AbortSignal.timeout(timeout),
        });
      } catch (error) {
        throw new Error(`Transmission doesn't answer (${error.cause?.code ?? error.name})`);
      }
      if (r.status === 409) {
        // Its CSRF guard: the session id to send from now on
        session = r.headers.get('x-transmission-session-id') ?? '';
        continue;
      }
      if (r.status === 401) throw new Error('Transmission refused the login (TRANSMISSION_PASS)');
      if (!r.ok) throw new Error(`Transmission answered ${r.status}`);
      const body = await r.json();
      if (body.result !== 'success') throw new Error(`Transmission: ${body.result}`);
      return body.arguments;
    }
    throw new Error('Transmission kept asking for a new session id');
  }

  return {
    count: async () => (await call('torrent-get', { fields: ['id'] })).torrents.length,
  };
}
