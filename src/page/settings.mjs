// The settings as the page shows them: ../settings.mjs's view (secrets masked), and what the page needs to draw it: the
// features and what they need, the kinds of connections, and what was found by itself.
import { join } from 'node:path';
import { LOCAL } from '../auth.mjs';
import { CLIENTS } from '../downloadclient.mjs';
import { NOTIFIERS } from '../notifiers.mjs';
import { FEATURES } from '../settings/features.mjs';

const mapValues = (object, fn) => Object.fromEntries(Object.entries(object).map(([k, v]) => [k, fn(v)]));

const NOTIFIER_TYPES = mapValues(NOTIFIERS, ({ label, fields }) => ({
  label,
  fields: fields.map(({ name, label: said, secret, required, placeholder }) => ({
    name,
    label: said,
    secret: !!secret,
    required: !!required,
    placeholder,
  })),
}));

/**
 * { cfg, store, svc, mqtt, port, has: { bazarr(), downloadClient() } } → a function of who asks. The API key is shown
 * to a signed-in administrator only: never to a visitor let in for being local.
 */
export function settingsView({ cfg, store, svc, mqtt, port, has }) {
  const feature = ({ label, help, destructive, needs }) => ({
    label,
    help,
    destructive: !!destructive,
    available: needs ? has[needs]() : true,
    needs: needs ?? null,
  });

  return (user = null) => {
    const view = store.view();
    const { main, jellyfin } = svc.current();
    return {
      ...view,
      featureInfo: mapValues(FEATURES, feature),
      clientTypes: CLIENTS,
      notifierTypes: NOTIFIER_TYPES,
      general: {
        ...view.general,
        apiKey: user && user !== LOCAL ? store.apiKey() : null,
        logs: cfg.dataDir ? join(cfg.dataDir, 'logs') : null,
        port,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        seerrFoundUrl: main?.applicationUrl || '',
        jellyfinFoundUrl: jellyfin?.externalHostname || '',
        dataDir: cfg.dataDir,
        mqtt: mqtt.configured(),
      },
    };
  };
}
