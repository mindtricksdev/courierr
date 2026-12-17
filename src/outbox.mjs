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
// A test (check.mjs, test: true) or MQTT_SEND_READABLE_NOTIFICATIONS=false only logs the message instead of publishing it.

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

/** `publish(topic, payload, { qos, retain })`: the MQTT client's (tests give a recorder). */
export function outbox({ publish, log, notify: enabled = true, now = () => Date.now() }) {
  async function notify(note, { test = false } = {}) {
    const call = notifyCall(note);
    const who = call.data?.whatsapp_to ? ' (and WhatsApp to the requester)' : '';
    if (test || !enabled) {
      log(`${test ? 'test: would notify' : 'MQTT_SEND_READABLE_NOTIFICATIONS is off, not sent'}: "${call.title}"${who}: ${String(call.message ?? '').replaceAll('\n', ' / ')}`);
      return { sent: false, test, note: call };
    }
    publish(`${TOPIC}/notify`, call, { qos: 1 });
    log(`notified "${call.title}"${who}`);
    return { sent: true, note: call };
  }

  /** arr/event/<source>/<type>: `body` plus when it happened. */
  function event(source, type, body, { test = false } = {}) {
    const payload = clean({ source, type, at: new Date(now()).toISOString(), ...body });
    if (test) log(`test: would tell ${TOPIC}/event/${source}/${type}`);
    else publish(`${TOPIC}/event/${source}/${type}`, payload, { qos: 1 });
    return payload;
  }

  return { notify, event };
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
