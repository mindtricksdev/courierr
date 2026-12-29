// The frame around every page: the header with the connections' dots, the menu, the toolbar, and which page is shown.
// A data page is read again every 5 seconds; a form isn't (it would lose what's being typed).
import { api, isSignedOut, post, SIGNED_OUT } from './api.js';
import { esc, statusIcon } from './html.js';
import { icon } from './icons.js';

const REFRESH_EVERY = 5000;
const STATUS_EVERY = 15000;
/** The user, as Courierr calls a visitor let in for being on the local network (auth.mjs). */
export const LOCAL = 'local network';

const NAV = [
  { path: '/activity', label: 'Activity', icon: 'activity' },
  { path: '/library', label: 'Library', icon: 'library' },
  { path: '/downloads', label: 'Downloads', icon: 'downloads' },
  {
    path: '/settings',
    label: 'Settings',
    icon: 'settings',
    sub: [
      ['/settings/general', 'General'],
      ['/settings/connections', 'Connections'],
      ['/settings/features', 'Features'],
      ['/settings/notifications', 'Notifications'],
    ],
  },
  {
    path: '/system',
    label: 'System',
    icon: 'system',
    sub: [
      ['/system/status', 'Status'],
      ['/system/tasks', 'Tasks'],
      ['/system/logs', 'Logs'],
    ],
  },
];

const $app = document.getElementById('app');
const state = { user: null, status: null, isDirty: false };
const timers = { page: null, status: null };
let pages = {};

/** `all`: { <path>: { title, render(element), isForm } }. */
export function setPages(all) {
  pages = all;
}

/** The whole frame, for `user`, and its status kept up to date. */
export async function open(user) {
  state.user = user;
  clearInterval(timers.status);
  await refreshStatus();
  await show();
  timers.status = setInterval(refreshStatus, STATUS_EVERY);
}

/** Another screen instead of the frame (the sign-in, the first setup): nothing refreshes behind it. */
export function showAlone(title, html) {
  clearInterval(timers.page);
  clearInterval(timers.status);
  document.title = `${title} - Courierr`;
  $app.innerHTML = html;
  return $app;
}

// ---- which page

function currentPath() {
  const path = location.pathname.replace(/\/+$/, '');
  if (pages[path]) return path;
  return NAV.find((n) => n.sub && n.path === path)?.sub[0][0] ?? NAV[0].path;
}

function go(path) {
  if (state.isDirty && !confirm('You have unsaved changes. Leave this page?')) return;
  history.pushState(null, '', path);
  document.body.classList.remove('nav-open');
  show();
}

addEventListener('popstate', () => show());
document.addEventListener('click', (e) => {
  const link = e.target.closest('a[data-go]');
  if (!link || e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  go(link.getAttribute('href'));
});

/** Draws the page the address names, from the start. */
export async function show() {
  clearInterval(timers.page);
  state.isDirty = false;
  const { title, render, isForm } = pages[currentPath()];
  document.title = `${title} - Courierr`;
  $app.innerHTML = frame();
  $app.querySelector('.menu').onclick = () => document.body.classList.toggle('nav-open');
  document.getElementById('signout').onclick = async () => {
    await post('/logout').catch(() => {});
    dispatchEvent(new Event(SIGNED_OUT));
  };
  const page = document.getElementById('page');
  const draw = async () => {
    try {
      await render(page);
    } catch (error) {
      if (!isSignedOut(error))
        page.innerHTML = `<div class="section">${statusIcon('error', 'error')} ${esc(error.message)}</div>`;
    }
  };
  await draw();
  // Signed out meanwhile, or another page by now: nothing to refresh
  if (page.isConnected && !isForm) timers.page = setInterval(draw, REFRESH_EVERY);
}

// ---- what's drawn

function frame() {
  return `
    <header class="header">
      <button class="menu" aria-label="Menu">${icon('menu')}</button>
      <a class="brand" href="/activity" data-go><img src="/logo.svg" alt="Courierr logo"><span>Courierr</span></a>
      <div class="spacer"></div>
      <div class="dots" id="dots">${connectionDots()}</div>
      <div class="user">
        <span class="hide-phone">${esc(state.user)}</span>
        ${signButton()}
      </div>
    </header>
    <nav class="sidebar nav" aria-label="Pages">${menu()}</nav>
    <main class="content">
      <div class="toolbar" id="toolbar"></div>
      <div class="page" id="page"><div class="empty">Loading…</div></div>
    </main>`;
}

/** Out, or in: a visitor let in for being on the local network hasn't signed in. */
function signButton() {
  const isIn = state.user !== LOCAL;
  const label = isIn ? 'Sign out' : 'Sign in';
  return `<button title="${label}" aria-label="${label}" id="signout">${icon(isIn ? 'signout' : 'signin')}</button>`;
}

function connectionDots() {
  const dot = ({ ok, name, version, detail }) => {
    const connected = version ? `connected (${version})` : 'connected';
    const title = `${name}: ${ok ? connected : (detail ?? '')}`;
    return `<span class="dot ${ok ? 'ok' : 'bad'}" title="${esc(title)}"><i></i>${esc(name)}</span>`;
  };
  return (state.status?.connections ?? [])
    .filter((c) => c.configured)
    .map(dot)
    .join('');
}

function menu() {
  const path = currentPath();
  const link = (to, html, isActive) => `<a href="${to}" data-go class="${isActive ? 'active' : ''}">${html}</a>`;
  return NAV.map((n) => {
    const isActive = path === n.path || path.startsWith(`${n.path}/`);
    const badge = n.path === '/system' ? healthBadge() : '';
    const main = link(n.sub?.[0][0] ?? n.path, `${icon(n.icon)}<span>${n.label}</span>${badge}`, isActive);
    if (!n.sub || !isActive) return main;
    return `${main}<div class="sub">${n.sub.map(([to, label]) => link(to, label, to === path)).join('')}</div>`;
  }).join('');
}

/** How many problems there are, red when one is an error. */
function healthBadge() {
  const health = state.status?.health ?? [];
  const errors = health.filter((h) => h.level === 'error').length;
  const warnings = health.filter((h) => h.level === 'warning').length;
  return errors + warnings ? `<span class="badge ${errors ? 'error' : ''}">${errors + warnings}</span>` : '';
}

/** A page that has just read the status gives it to the frame too. */
export function keepStatus(status) {
  state.status = status;
}

async function refreshStatus() {
  try {
    state.status = await api('/status');
  } catch {
    // Said by the page itself
    return;
  }
  const dots = document.getElementById('dots');
  if (!dots) return;
  dots.innerHTML = connectionDots();
  const sidebar = document.querySelector('.sidebar');
  const scrolled = sidebar.scrollTop;
  sidebar.innerHTML = menu();
  sidebar.scrollTop = scrolled;
}

// ---- the toolbar

export const REFRESH = { id: 'refresh', icon: 'refresh', label: 'Refresh', run: () => show() };
export const SEPARATOR = '|';

/** `buttons`: { id, icon, label, title?, isDisabled?, run() }, or SEPARATOR. */
export function toolbar(...buttons) {
  const bar = document.getElementById('toolbar');
  bar.innerHTML = buttons
    .map((b) =>
      b === SEPARATOR
        ? '<span class="sep"></span>'
        : `<button data-act="${b.id}" ${b.isDisabled ? 'disabled' : ''} title="${esc(b.title ?? b.label)}">
            ${icon(b.icon)}<span>${esc(b.label)}</span>
          </button>`,
    )
    .join('');
  bar.onclick = (e) => {
    const { act } = e.target.closest('button[data-act]:not([disabled])')?.dataset ?? {};
    buttons.find((b) => act && b.id === act)?.run();
  };
}

/** A form's toolbar: Save, once something changed. Leaving the page then asks first. */
export function saveBar(isDirty, save) {
  state.isDirty = isDirty;
  toolbar({
    id: 'save',
    icon: 'save',
    label: isDirty ? 'Save Changes' : 'No Changes',
    isDisabled: !isDirty,
    run: save,
  });
}
