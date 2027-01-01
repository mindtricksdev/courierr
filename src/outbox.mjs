// What Courierr tells, on the MQTT broker (the contract: README.md, "MQTT"):
//   arr/notify                  a message, exactly the data of a Home Assistant notify action (notify.mobile_app_*):
//                               an automation passes it on as it is (`data: "{{ trigger.payload_json }}"`)
//   arr/event/<source>/<type>   what happened, as clean JSON (not retained): for anything that wants to react
// A message:
//   { title, message,
//     data: { tag, group, channel, importance?, priority?, color, notification_icon, image? (the poster), actions?,
//             persistent?, whatsapp_to? (the requester's Seerr email or name), whatsapp_message?,
//             logbook?: { name, message, entity_id? } } }
// Nothing else at the top level. The companion app ignores the keys it doesn't know (whatsapp_*, logbook): they're for
// an automation that does more than the push.
// A test (check.mjs, test: true) or readable notifications turned off on the page only logs the message instead of
// publishing it. Each message also goes to the notification connections (delivery.mjs) and the page's activity list.
import { createHash } from 'node:crypto';
import { delivery } from './delivery.mjs';

export const TOPIC = 'arr';

// A message as the producers word it (flat) → the notify call. icon is the companion app's notification_icon.
const DATA = [
  'tag',
  'group',
  'channel',
  'importance',
  // 'high': Android shows it at once, asleep or not (no ttl: 0, which loses it on a phone without signal)
  'priority',
  'color',
  'icon',
  'image',
  'actions',
  'persistent',
  'whatsapp_to',
  'whatsapp_message',
  'logbook',
];
const RENAMED = { icon: 'notification_icon' };
// The colors that mean something went wrong
const REDS = ['#f44336', '#f05050', '#e53935', '#d32f2f'];
/** Who's watching what is news for this long (ms): it isn't sent later. */
const PLAYBACK_KEPT = 10 * 60000;
/** An iPhone's message with a longer tag never arrives (bytes; Apple's limit). */
const TAG_MOST = 64;

/** A tag as it is, a long one by a hash of it (the same text, the same tag). */
function shortTag(tag) {
  if (Buffer.byteLength(tag) <= TAG_MOST) return tag;
  return `${tag.split(/[ #]/)[0].slice(0, 40)} ${createHash('sha256').update(tag).digest('hex').slice(0, 16)}`;
}

/**
 * `{ title, message, icon, color, tag, …, whatsapp_to, logbook }` → `{ title, message, data: { … } }` (empty fields
 * left out).
 */
export function notifyCall(note) {
  const data = {};
  for (const k of DATA) if (note[k] !== undefined) data[RENAMED[k] ?? k] = note[k];
  if (data.tag) data.tag = shortTag(data.tag);
  return clean({ title: note.title, message: note.message, data });
}

/**
 * `publish(topic, payload, { qos, retain, keepFor })`: the MQTT client's (tests give a recorder; null: no MQTT);
 * `notify`: whether readable messages go out (a function: the page's setting, read each time); `connections()`: the
 * notification connections (notifiers.mjs) each message also goes to; `journal`: the page's recent activity
 * (journal.mjs).
 */
export function outbox({
  publish,
  log,
  notify: enabled = true,
  now = () => Date.now(),
  connections = () => [],
  send,
  sleep,
  journal = null,
}) {
  const isOn = () => (typeof enabled === 'function' ? enabled() : enabled);
  const { pass, failing, idle } = delivery({ connections, send, log, now, sleep });

  async function notify(note, { test = false } = {}) {
    const call = notifyCall(note);
    const what = `"${call.title}"${call.data?.whatsapp_to ? ' (and WhatsApp to the requester)' : ''}`;
    if (!test) keep(call);
    if (test || !isOn()) {
      const why = test ? 'test: would notify' : 'readable notifications are off, not sent';
      log(`${why}: ${what}: ${String(call.message ?? '').replaceAll('\n', ' / ')}`);
      return { sent: false, test, note: call };
    }
    const keepFor = note.group === 'jellyfin_playback' ? PLAYBACK_KEPT : undefined;
    publish?.(`${TOPIC}/notify`, call, { qos: 1, keepFor });
    const targets = connections().filter((c) => c.enabled);
    for (const target of targets) pass(target, call, { keepFor });
    log(`notified ${what}${targets.length ? ` (and ${targets.map((c) => c.name).join(', ')})` : ''}`);
    return { sent: true, note: call };
  }

  /** What happened, on the page whatever is sent (not playback: that's what the activity log of Jellyfin is for). */
  function keep({ title, message, data = {} }) {
    if (data.group === 'jellyfin_playback') return;
    const level = REDS.includes(data.color?.toLowerCase()) ? 'error' : 'info';
    journal?.add({ kind: data.group ?? 'courierr', subject: title, text: message, level });
  }

  /** arr/event/<source>/<type>: `body` plus when it happened. */
  function event(source, type, body, { test = false } = {}) {
    const payload = clean({ source, type, at: new Date(now()).toISOString(), ...body });
    if (test) log(`test: would tell ${TOPIC}/event/${source}/${type}`);
    else {
      const keepFor = type.startsWith('playback_') ? PLAYBACK_KEPT : undefined;
      publish?.(`${TOPIC}/event/${source}/${type}`, payload, { qos: 1, keepFor });
    }
    return payload;
  }

  return { notify, event, failing, idle };
}

/** Without the fields that say nothing (undefined, null, ''), so the receiver can test for presence. */
export function clean(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') continue;
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? clean(v) : v;
  }
  return out;
}
