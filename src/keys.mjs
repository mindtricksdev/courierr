// The keys nobody has to type: Seerr's, from its settings.json, and Bazarr's, from its config.yaml, when their config
// folders are mounted read-only at /seerr and /bazarr. Asked for at each use, so a new key is followed; never copied
// into Courierr's own settings, never shown.
import { readFileSync, statSync } from 'node:fs';

/** Where each is looked for (Bazarr keeps its config.yaml in config/ inside its config folder: either folder works). */
export const KEY_FILES = { seerr: ['/seerr/settings.json'], bazarr: ['/bazarr/config.yaml', '/bazarr/config/config.yaml'] };

/** Seerr's: main.apiKey. */
export const seerrKey = (text) => JSON.parse(text)?.main?.apiKey;

/** Bazarr's: the `apikey` of its `auth:` section. */
export function bazarrKey(text) {
  let inAuth = false;
  for (const line of String(text).split('\n')) {
    if (/^\S/.test(line)) inAuth = /^auth:\s*$/.test(line);
    else if (inAuth) {
      const m = line.match(/^\s+apikey:\s*['"]?([^'"\s]*)['"]?\s*$/);
      if (m) return m[1] || null;
    }
  }
  return null;
}

/** { seerr(), bazarr() }: each app's key now, or null. A file is read again only when it changed; one that's there but not
 * ours to read is said once. */
export function mountedKeys(files = KEY_FILES, log = () => {}) {
  const read = new Map();
  const denied = new Set();
  const from = (file, parse) => {
    try {
      const st = statSync(file);
      const stamp = `${st.size}:${st.mtimeMs}`;
      if (read.get(file)?.stamp !== stamp) {
        const key = parse(readFileSync(file, 'utf8'));
        read.set(file, { stamp, key: typeof key === 'string' && key ? key : null });
      }
      return read.get(file).key;
    } catch (error) {
      if (error.code === 'EACCES' && !denied.has(file)) denied.add(file), log(`setup: ${file} is there, but this user may not read it (PUID: the user that app runs as)`);
      return null;
    }
  };
  const first = (list, parse) => list.reduce((key, file) => key ?? from(file, parse), null);
  return { seerr: () => first(files.seerr, seerrKey), bazarr: () => first(files.bazarr, bazarrKey) };
}
