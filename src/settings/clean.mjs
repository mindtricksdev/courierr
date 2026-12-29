// Checking what's given for a setting: each function returns it as it's kept, or throws an error the page shows.
//
// Secrets go to the page masked. One that comes back masked keeps the saved value, but only for the same address: a
// saved secret is never sent somewhere new.
import { randomUUID } from 'node:crypto';
import { httpUrl, parseMqttUrl } from '../config.mjs';
import { CLIENTS } from '../downloadclient.mjs';
import { trimSlash } from '../files.mjs';
import { NOTIFIERS } from '../notifiers.mjs';

export const MASK = '********';

const text = (value) => String(value ?? '').trim();
const isGiven = (c) => !!c && text(c.url) !== '';

function secret(given, saved, isSameAddress) {
  if (given !== MASK) return text(given);
  return (isSameAddress && saved) || '';
}

/** Throws unless it's an http(s) address; returns it as a URL. */
function webAddress(value, message) {
  const url = URL.parse(value);
  if (!url || !/^https?:$/.test(url.protocol)) throw new Error(message);
  return url;
}

/**
 * Origins allowed to show the page in a frame (a dashboard: "http://192.168.1.5:8095"): a list, or text with spaces or
 * commas.
 */
export function cleanOrigins(given) {
  const list = Array.isArray(given) ? given : String(given ?? '').split(/[\s,]+/);
  const origins = list.filter(Boolean).map((address) => {
    if (!URL.canParse(address)) throw new Error(`"${address}" isn't an address (http://host:port)`);
    return webAddress(address, `"${address}" isn't an http(s) address`).origin;
  });
  return [...new Set(origins)];
}

/**
 * Seerr: { url, apiKey }, both needed (everything else is found through it); an empty key when `fileKey`: read from
 * Seerr's settings.json (mounted read-only at /seerr) at each use, so a new key is followed.
 */
export function cleanSeerr(c, old = null, { fileKey = false } = {}) {
  if (!c || (!c.url && !c.apiKey)) throw new Error('Seerr: its URL and API key are needed');
  const url = httpUrl(c.url, 'Seerr: the URL');
  const apiKey = secret(c.apiKey, old?.apiKey, old?.url === url);
  if (!apiKey && !fileKey) {
    const hint =
      c.apiKey === MASK
        ? 'the saved one is only sent to the address it was saved for'
        : "or mount Seerr's config folder at /seerr, read-only";
    throw new Error(`Seerr: its API key is needed (${hint})`);
  }
  return { url, apiKey };
}

/** Bazarr: { url, apiKey } (an empty key: read from its mounted config.yaml); null: none. */
export function cleanBazarr(c, old = null) {
  if (!isGiven(c)) return null;
  const url = httpUrl(c.url, 'Bazarr: the URL');
  return { url, apiKey: secret(c.apiKey, old?.apiKey, old?.url === url) };
}

/** The MQTT broker: { url: 'mqtt://host:port', username, password } (a login in the URL is taken out); null: none. */
export function cleanMqtt(c, old = null) {
  if (!isGiven(c)) return null;
  const { url, username, password } = parseMqttUrl(c.url, 'MQTT: the URL');
  return {
    url,
    username: username || text(c.username),
    password: password || secret(c.password, old?.password, old?.url === url),
  };
}

/** The download client: { type, url, username, password }; null: none. */
export function cleanClient(c, old = null) {
  if (!c?.type) return null;
  const { type } = c;
  if (!CLIENTS[type]) throw new Error(`unknown download client "${type}" (${Object.keys(CLIENTS).join(' or ')})`);
  const url = trimSlash(text(c.url));
  webAddress(url, `${CLIENTS[type]}: the URL must be an http(s) address`);
  const isSame = old?.type === type && old.url === url;
  // A password may start or end with a space
  const password = c.password === MASK ? secret(MASK, old?.password, isSame) : String(c.password ?? '');
  return { type, url, username: text(c.username), password };
}

/** A notification connection: { id, type, name, enabled, fields }; `old`: the saved one. */
export function cleanConnection(c, old = null) {
  const kind = NOTIFIERS[c?.type];
  if (!kind) throw new Error(`unknown connection type "${c?.type}"`);
  // The same destination: the same type, at the same server or URL
  const isSame =
    old?.type === c.type && (kind.target ?? []).every((name) => text(old.fields?.[name]) === text(c.fields?.[name]));
  const fields = {};
  for (const field of kind.fields) {
    const given = c.fields?.[field.name];
    const value = field.secret ? secret(given, text(old?.fields?.[field.name]), isSame) : text(given);
    if (field.required && !value) throw new Error(`${kind.label}: ${field.label} is needed`);
    if (field.url && value) webAddress(value, `${kind.label}: ${field.label} must be an http(s) address`);
    fields[field.name] = value;
  }
  return {
    id: c.id || randomUUID(),
    type: c.type,
    name: String(c.name || kind.label).slice(0, 60),
    enabled: c.enabled !== false,
    fields,
  };
}

/** A notification connection as the page sees it: its secrets masked. */
export function masked(c) {
  const secrets = new Set((NOTIFIERS[c.type]?.fields ?? []).filter((f) => f.secret).map((f) => f.name));
  const seen = ([name, value]) => [name, value && secrets.has(name) ? MASK : value];
  return { ...c, fields: Object.fromEntries(Object.entries(c.fields).map(seen)) };
}
