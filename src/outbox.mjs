// What Courierr tells, on the MQTT broker (the contract: README.md, "MQTT"):
//   arr/notify                  a message, exactly the data of a Home Assistant notify action (notify.mobile_app_*):
//                               an automation passes it on as it is (`data: "{{ trigger.payload_json }}"`)
//   arr/event/<source>/<type>   what happened, as clean JSON (not retained): for anything that wants to react
// A message:
//   { title, message,
//     data: { tag, group, channel, importance?, color, notification_icon, image? (the poster), actions?, persistent?,
//             whatsapp_to? (the requester's Seerr email or name), whatsapp_message?, logbook?: { name, message, entity_id? } } }
// Nothing else at the top level. The companion app ignores the keys it doesn't know (whatsapp_*, logbook): they're for
// an automation that does more than the push.
// A test (check.mjs, test: true) or readable notifications turned off on the page only logs the message instead of
// publishing it. Each message also goes to the notification connections (notifiers.mjs) and the page's activity list.

import { sendTo } from './notifiers.mjs';

export const TOPIC = 'arr';

// A message as the producers word it (flat) → the notify call. icon is the companion app's notification_icon.
const DATA = ['tag', 'group', 'channel', 'importance', 'color', 'icon', 'image', 'actions', 'persistent', 'whatsapp_to', 'whatsapp_message', 'logbook'];
const RENAMED = { icon: 'notification_icon' };

/** `{ title, message, icon, color, tag, …, whatsapp_to, logbook }` → `{ title, message, data: { … } }` (empty fields left out). */
export function notifyCall(note) {
  const data = {};
  for (const k of DATA) if (note[k] !== undefined) data[RENAMED[k] ?? k] = note[k];
  return clean({ title: note.title, message: note.message, data });
}

/**
 * `publish(topic, payload, { qos, retain })`: the MQTT client's (tests give a recorder; null: no MQTT); `notify`: whether
 * readable messages go out (a function: the page's setting, read each time); `connections()`: the notification
 * connections (notifiers.mjs) each message also goes to; `journal`: the page's recent activity (journal.mjs).
 */
export function outbox({ publish, log, notify: enabled = true, now = () => Date.now(), connections = () => [], send = null, journal = null }) {
  const isOn = () => (typeof enabled === 'function' ? enabled() : enabled);
  // Each connection's last failure, for the page's health (cleared when it works again)
  const failing = new Map();
  async function notify(note, { test = false } = {}) {
    const call = notifyCall(note);
    const who = call.data?.whatsapp_to ? ' (and WhatsApp to the requester)' : '';
    // What happened, on the page whatever is sent (not playback: that's what the activity log of Jellyfin is for)
    if (!test && call.data?.group !== 'jellyfin_playback') journal?.add({ kind: call.data?.group ?? 'courierr', subject: call.title, text: call.message, level: /^#(f44336|f05050|e53935|d32f2f)$/i.test(call.data?.color ?? '') ? 'error' : 'info' });
    if (test || !isOn()) {
      log(`${test ? 'test: would notify' : 'readable notifications are off, not sent'}: "${call.title}"${who}: ${String(call.message ?? '').replaceAll('\n', ' / ')}`);
      return { sent: false, test, note: call };
    }
    if (publish) publish(`${TOPIC}/notify`, call, { qos: 1 });
    const targets = connections().filter((c) => c.enabled);
    for (const c of targets) {
      (send ?? sendTo)(c, call).then(
        () => failing.delete(c.id),
        (error) => {
          if (failing.get(c.id) !== error.message) log(`notify: ${error.message}`);
          failing.set(c.id, error.message);
        },
      );
    }
    log(`notified "${call.title}"${who}${targets.length ? ` (and ${targets.map((c) => c.name).join(', ')})` : ''}`);
    return { sent: true, note: call };
  }

  /** arr/event/<source>/<type>: `body` plus when it happened. */
  function event(source, type, body, { test = false } = {}) {
    const payload = clean({ source, type, at: new Date(now()).toISOString(), ...body });
    if (test) log(`test: would tell ${TOPIC}/event/${source}/${type}`);
    else publish?.(`${TOPIC}/event/${source}/${type}`, payload, { qos: 1 });
    return payload;
  }

  return { notify, event, failing: () => failing };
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
