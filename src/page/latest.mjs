// Whether there's a newer Courierr: the highest version among GitHub's tags, asked every 6 hours. Settings → General
// can turn it off (it asks api.github.com).

const ASKED_EVERY = 6 * 3600000;
const TAGS = 'https://api.github.com/repos/mindtricksdev/courierr/tags?per_page=30';

/** 2.10.0 > 2.9.3. */
export function newer(a, b) {
  const numbers = (version) => String(version).split('.').map(Number);
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

/**
 * { wanted() (the setting), now, fetchImpl } → a function giving the latest version, null when it isn't known (yet: it
 * never waits for GitHub).
 */
export function latestVersion({ wanted, now, fetchImpl }) {
  const known = { at: 0, version: null };

  async function ask() {
    try {
      const response = await fetchImpl(TAGS, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(10000),
      });
      const tags = response.ok ? await response.json() : [];
      const versions = tags.map((t) => t.name.replace(/^v/, '')).filter((v) => /^\d+\.\d+\.\d+$/.test(v));
      known.version = versions.reduce((best, v) => (!best || newer(v, best) ? v : best), null);
    } catch {
      // Not known: asked again later
    }
  }

  return function latest() {
    if (!wanted()) return null;
    if (now() - known.at >= ASKED_EVERY) {
      known.at = now();
      ask();
    }
    return known.version;
  };
}
