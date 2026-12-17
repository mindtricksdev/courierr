// What Courierr tells, on the MQTT broker (the contract: README.md, "MQTT"):
//   arr/notify                  a message, ready to send (Home Assistant's automation delivers it and decides nothing)
//   arr/event/<source>/<type>   what happened, as clean JSON (not retained): for anything that wants to react
// A message:
//   { title, message, icon, color, tag, group, importance?, persistent?, image?, actions?,
//     whatsapp_to?: <requester's Seerr email or name>, whatsapp_message?, logbook?: { name, message, entity_id? } }
// A test (check.mjs, test: true) or MQTT_SEND_READABLE_NOTIFICATIONS=false only logs the message instead of publishing it.

export const TOPIC = 'arr';

/** `publish(topic, payload, { qos, retain })`: the MQTT client's (tests give a recorder). */
export function outbox({ publish, log, notify: enabled = true, now = () => Date.now() }) {
  async function notify(note, { test = false } = {}) {
    const who = note.whatsapp_to ? ' (and WhatsApp to the requester)' : '';
    if (test || !enabled) {
      log(`${test ? 'test: would notify' : 'MQTT_SEND_READABLE_NOTIFICATIONS is off, not sent'}: "${note.title}"${who}: ${String(note.message ?? '').replaceAll('\n', ' / ')}`);
      return { sent: false, test, note };
    }
    publish(`${TOPIC}/notify`, clean(note), { qos: 1 });
    log(`notified "${note.title}"${who}`);
    return { sent: true, note };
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
