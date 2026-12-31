// Small file helpers every part shares: state kept atomically (a temporary file, then a rename, so a stop or a crash
// never leaves half a file), and the path and inode forms used to compare files.
import { writeFileSync, renameSync } from 'node:fs';

/** Writes `data` as JSON to `file`, atomically. Throws when it can't (the caller says so in its own words). */
export function saveJson(file, data, { pretty = false, mode } = {}) {
  const tmp = `${file}.tmp`;
  const text = pretty ? `${JSON.stringify(data, undefined, 1)}\n` : JSON.stringify(data);
  writeFileSync(tmp, text, mode ? { mode } : undefined);
  renameSync(tmp, file);
}

/** A path or URL without its trailing slashes. */
export const trimSlash = (p) => String(p ?? '').replace(/\/+$/, '');

/** A file's identity: its device and inode (two hardlinks share it). */
export const inode = (st) => `${st.dev}:${st.ino}`;

/** The login in a URL: { username, password }; throws when it can't be read. */
export function loginIn({ username, password }) {
  try {
    return { username: decodeURIComponent(username), password: decodeURIComponent(password) };
  } catch {
    throw new Error('a % in the username or password is written %25');
  }
}
