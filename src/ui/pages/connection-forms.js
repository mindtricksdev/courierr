// One form per app Courierr connects to: in Settings → Connections, and in the first start's setup.
import { attempt, post, toast } from '../lib/api.js';
import { esc, field, input, label, note, onClick, section, select } from '../lib/html.js';

export const CONNECTIONS = {
  seerr: {
    title: 'Seerr',
    help: 'Everything else is found through Seerr: Radarr, Sonarr and Jellyfin (their addresses and API keys) come from its own settings, and you sign in with Jellyfin.',
    fields: [
      {
        name: 'url',
        label: 'URL',
        placeholder: 'http://seerr:5055',
        help: 'As Courierr reaches it (on the same Docker network: the container’s name).',
      },
      {
        name: 'apiKey',
        label: 'API Key',
        isSecret: true,
        help: 'Seerr → Settings → General → API Key. Empty: read from Seerr’s settings.json (mount Seerr’s config folder at /seerr, read-only), so a new key is followed.',
      },
    ],
  },
  bazarr: {
    title: 'Bazarr',
    help: 'Its language profiles decide which tracks a file keeps and which subtitles Jellyfin prefers.',
    fields: [
      { name: 'url', label: 'URL', placeholder: 'http://bazarr:6767' },
      {
        name: 'apiKey',
        label: 'API Key',
        isSecret: true,
        help: 'Empty: read from Bazarr’s config.yaml (mount Bazarr’s config folder at /bazarr, read-only), so a new key is followed.',
      },
    ],
  },
  downloadClient: {
    title: 'Download Client',
    help: 'The client Radarr and Sonarr download with: for cleaning up finished downloads, and so a file still seeding isn’t touched. Transmission and qBittorrent work today.',
    fields: [
      { name: 'type', label: 'Client', isSelect: true },
      { name: 'url', label: 'URL', placeholder: 'http://transmission:9091 or http://qbittorrent:8080' },
      { name: 'username', label: 'Username' },
      {
        name: 'password',
        label: 'Password',
        isSecret: true,
        help: 'Empty: read from Radarr’s own settings (mount Radarr’s config folder at /radarr, or Sonarr’s at /sonarr, read-only), so a new one is followed.',
      },
    ],
  },
  mqtt: {
    title: 'MQTT',
    help: 'For Home Assistant: readable messages on arr/notify, events on arr/event/…, and the arr sensors (Settings → Features).',
    fields: [
      { name: 'url', label: 'URL', placeholder: 'mqtt://192.168.1.10:1883' },
      { name: 'username', label: 'Username' },
      { name: 'password', label: 'Password', isSecret: true },
    ],
  },
};

// The environment sets these with one URL, the login in it
const SET_BY_URL = ['mqtt', 'downloadClient'];

const envName = (name, key) =>
  `COURIERR__${name.toUpperCase()}__${(SET_BY_URL.includes(name) ? 'url' : key).toUpperCase()}`;

/** Whether the environment sets a field: shown, but not changed here. `settings`: as GET /settings gives them. */
const isLocked = (settings, name, key) => settings.locked.includes(name) || settings.locked.includes(`${name}.${key}`);
export const isAllLocked = (settings, name) => CONNECTIONS[name].fields.every((f) => isLocked(settings, name, f.name));

/** One app's form: what the environment sets is shown locked, a secret masked. */
export function connectionForm(settings, name, { isOptional = false } = {}) {
  const { title, help, fields } = CONNECTIONS[name];
  const save = isAllLocked(settings, name) ? '' : `<button class="btn primary" data-save="${name}">Save</button>`;
  const buttons = `<div style="display:flex;gap:10px"><button class="btn" data-test="${name}">Test</button>${save}</div>`;
  const form = section(
    title + (isOptional ? ` ${label('optional')}` : ''),
    note(esc(help)) + fields.map((f) => fieldRow(settings, name, f)).join('') + field('', buttons),
  );
  return form.replace('<div class="section">', `<div class="section" data-connection="${name}">`);
}

function fieldRow(settings, name, f) {
  const id = `${name}-${f.name}`;
  const value = settings[name]?.[f.name] ?? '';
  const locked = isLocked(settings, name, f.name);
  const ownKey = settings.keyFiles[name];
  let { placeholder } = f;
  if (f.isSecret && ownKey) {
    const owner = name === 'downloadClient' ? ownKey : CONNECTIONS[name].title;
    placeholder = `Read from ${owner}’s own settings`;
  }
  const control = f.isSelect
    ? select(id, { '': 'None', ...settings.clientTypes }, { value, isLocked: locked })
    : input(id, {
        value,
        placeholder,
        isSecret: f.isSecret,
        isLocked: locked,
        autocomplete: f.isSecret ? 'new-password' : 'off',
      });
  const help = locked ? `Set by the environment (${envName(name, f.name)}).` : esc(f.help);
  return field(f.label, control, { id, help });
}

/** What a form says (the environment's fields left out: they stay as it sets them); null: an optional app left empty. */
export function readConnection(settings, name) {
  const value = {};
  for (const f of CONNECTIONS[name].fields)
    if (!isLocked(settings, name, f.name)) value[f.name] = document.getElementById(`${name}-${f.name}`).value;
  const isEmpty = {
    downloadClient: () => value.type === '',
    bazarr: () => value.url?.trim() === '',
    mqtt: () => value.url?.trim() === '',
  }[name]?.();
  return isEmpty ? null : value;
}

/**
 * Says so when a form's secret wasn't kept: one that's saved is never sent to a new address. `before`: the section as
 * the form showed it (a secret masked), `given`: as it was sent, `after`: as it's saved now.
 */
export function sayLostSecret(title, fields, { before, given, after }) {
  const lost = fields.filter((f) => given?.[f.name] && given[f.name] === before?.[f.name] && !after?.[f.name]);
  if (lost.length) toast(`${title} is at a new address: type its ${listOf(lost)} again.`, 'error');
}

const listOf = (fields) => fields.map((f) => f.label).join(' and ');

/** The forms' Test buttons; `path`: where to ask, `more`: what else to send there. */
export const testOnClick = (root, settings, path, more = {}) =>
  onClick(root, '[data-test]', ({ dataset: { test: kind } }) =>
    attempt(async () => {
      const { message } = await post(path, { ...more, kind, value: readConnection(settings, kind) });
      toast(message);
    }),
  );

/** Where a message's links lead: the page's own address for Seerr or Jellyfin, when it isn't the one found. */
export function linkField(settings, key, { value, found }) {
  const { title, help } = LINKS[key];
  const locked = settings.locked.includes(`general.${key}`);
  return field(
    title,
    input(`link-${key}`, { value: value ?? '', placeholder: found || 'https://…', isLocked: locked }),
    { id: `link-${key}`, help: locked ? `Set by the environment (${envName('general', key)}).` : help },
  );
}

export const LINKS = {
  seerrPublicUrl: {
    title: 'Seerr',
    help: 'Where a message’s “View” button points. Empty: Seerr’s Application URL.',
  },
  jellyfinPublicUrl: {
    title: 'Jellyfin',
    help: 'Where posters load from. Empty: Jellyfin’s external URL in Seerr.',
  },
};

/** The links as typed, those the environment sets left out. */
export function readLinks(settings) {
  const keys = Object.keys(LINKS).filter((key) => !settings.locked.includes(`general.${key}`));
  return Object.fromEntries(keys.map((key) => [key, document.getElementById(`link-${key}`).value]));
}
