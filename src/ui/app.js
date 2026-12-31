// Courierr's page: plain JavaScript, no framework. Every bit of data comes from Courierr's own API (/api/v1/...).
// Pages like the *arr apps' (pages/): Activity, Library, Downloads, Settings (General, Connections, Features,
// Notifications), System (Status, Tasks, Logs). What they share is in lib/.
import { SIGNED_OUT, toast } from './lib/api.js';
import { hasUnsaved, LOCAL, open, setPages } from './lib/frame.js';
import { activityPage } from './pages/activity.js';
import { connectionsPage } from './pages/connections.js';
import { downloadsPage } from './pages/downloads.js';
import { featuresPage } from './pages/features.js';
import { generalPage } from './pages/general.js';
import { libraryPage } from './pages/library.js';
import { logsPage } from './pages/logs.js';
import { notificationsPage } from './pages/notifications.js';
import { renderSetup } from './pages/setup.js';
import { renderSignIn, SIGNED_IN } from './pages/sign-in.js';
import { statusPage } from './pages/status.js';
import { tasksPage } from './pages/tasks.js';

setPages({
  '/activity': { title: 'Activity', render: activityPage },
  '/library': { title: 'Library', render: libraryPage },
  '/downloads': { title: 'Downloads', render: downloadsPage },
  '/settings/general': { title: 'General', render: generalPage, isForm: true },
  '/settings/connections': { title: 'Connections', render: connectionsPage, isForm: true },
  '/settings/features': { title: 'Features', render: featuresPage, isForm: true },
  '/settings/notifications': { title: 'Notifications', render: notificationsPage, isForm: true },
  '/system/status': { title: 'Status', render: statusPage },
  '/system/tasks': { title: 'Tasks', render: tasksPage },
  '/system/logs': { title: 'Logs', render: logsPage, isLive: true },
});

addEventListener(SIGNED_IN, (e) => open(e.detail));
addEventListener(SIGNED_OUT, () => {
  // What's typed stays on the screen
  if (hasUnsaved()) toast('You were signed out. Sign in again in another tab, then save here.', 'error');
  else renderSignIn();
});

try {
  const { signedIn, user, setup } = await (await fetch('/api/v1/auth', { credentials: 'same-origin' })).json();
  // While Seerr isn't set up nobody can sign in, and a local visitor may not set it: the setup's token does
  if (setup && (!signedIn || user === LOCAL)) renderSetup();
  else if (signedIn) open(user);
  else renderSignIn();
} catch {
  renderSignIn({ error: 'Courierr doesn’t answer.' });
}
