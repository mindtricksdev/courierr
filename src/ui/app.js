// Courierr's page: plain JavaScript, no framework. Every bit of data comes from Courierr's own API (/api/v1/...).
// Pages like the *arr apps': Activity, Library, Downloads, Settings (General, Connections, Features, Notifications),
// System (Status, Tasks, Logs). Data pages refresh every 5 seconds.

const $app = document.getElementById('app');
const REFRESH_MS = 5000;

// ---- icons (24×24 paths)
const ICONS = {
  activity: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 5h-2v6l5 3 1-1.7-4-2.3V7Z',
  library: 'M4 4h16v16H4V4Zm2 2v2h2V6H6Zm10 0v2h2V6h-2ZM6 10v4h2v-4H6Zm10 0v4h2v-4h-2ZM6 16v2h2v-2H6Zm10 0v2h2v-2h-2ZM10 6v12h4V6h-4Z',
  downloads: 'M5 20h14v-2H5v2ZM19 9h-4V3H9v6H5l7 7 7-7Z',
  settings: 'M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3H9l-.3 2.9a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L4.6 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1c.5.4 1.1.7 1.7 1L9 21h6l.3-2.9c.6-.3 1.2-.6 1.7-1l2.5 1 2-3.5-2.1-1.6ZM12 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z',
  system: 'M4 5h16v10H4V5Zm-2 12h20v2H2v-2Z',
  refresh: 'M17.65 6.35A8 8 0 1 0 19.73 14h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35Z',
  play: 'M8 5v14l11-7L8 5Z',
  plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2Z',
  save: 'M17 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7l-4-4Zm-5 16a3 3 0 1 1 0-6 3 3 0 0 1 0 6Zm3-10H5V5h10v4Z',
  ok: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z',
  warning: 'M1 21h22L12 2 1 21Zm12-3h-2v-2h2v2Zm0-4h-2v-4h2v4Z',
  error: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 15h-2v-2h2v2Zm0-4h-2V7h2v6Z',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 15h-2v-6h2v6Zm0-8h-2V7h2v2Z',
  signout: 'M10 17l1.4-1.4L8.8 13H20v-2H8.8l2.6-2.6L10 7l-5 5 5 5ZM4 5h8V3H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h8v-2H4V5Z',
  menu: 'M3 6h18v2H3V6Zm0 5h18v2H3v-2Zm0 5h18v2H3v-2Z',
  tracks: 'M9.6 7.6A4 4 0 1 0 8 9.2L10.8 12 8 14.8a4 4 0 1 0 1.6 1.6L12 14l7 7h3v-1L9.6 7.6ZM6 8a2 2 0 1 1 0-4 2 2 0 0 1 0 4Zm0 12a2 2 0 1 1 0-4 2 2 0 0 1 0 4ZM19 3l-6 6 2 2 7-7V3h-3Z',
  trash: 'M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z',
  bell: 'M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2Zm6-6v-5c0-3.1-1.6-5.6-4.5-6.3V4a1.5 1.5 0 0 0-3 0v.7C7.6 5.4 6 7.9 6 11v5l-2 2v1h16v-1l-2-2Z',
  subtitles: 'M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2ZM4 12h4v2H4v-2Zm10 6H4v-2h10v2Zm6 0h-4v-2h4v2Zm0-4H10v-2h10v2Z',
  plug: 'M16 7V3h-2v4h-4V3H8v4H6v6l4 4v4h4v-4l4-4V7h-2Z',
  request: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm5 11h-4v4h-2v-4H7v-2h4V7h2v4h4v2Z',
  tv: 'M21 3H3a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5v2h8v-2h5a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm0 14H3V5h18v12Z',
  shield: 'M12 1 3 5v6c0 5.5 3.8 10.7 9 12 5.2-1.3 9-6.5 9-12V5l-9-4Z',
};
const icon = (name, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="${ICONS[name] ?? ICONS.info}"/></svg>`;

// ---- helpers
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function size(bytes) {
  let n = Math.max(0, Number(bytes) || 0) / 1048576;
  if (n > 0 && n < 0.5) return 'under 1 MB';
  const units = ['MB', 'GB', 'TB'];
  let u = 0;
  while (u < 2 && (u === 0 ? Math.round(n) : Math.round(n * 10) / 10) >= 1000) (n /= 1024), u++;
  const t = Math.round(n * 10) / 10;
  return `${u === 0 ? Math.round(n) : t < 100 && !Number.isInteger(t) ? t : Math.round(n)} ${units[u]}`;
}
function duration(sec) {
  const s = Math.max(0, sec);
  if (s < 60) return 'under a minute';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
  const d = Math.round(s / 86400);
  if (d <= 13) return `${d} day${d > 1 ? 's' : ''}`;
  if (d < 56) return `${Math.round(d / 7)} weeks`;
  const mo = Math.round(d / 30.44);
  return mo < 12 ? `${Math.max(2, mo)} months` : Math.round(d / 365.25) <= 1 ? 'a year' : `${Math.round(d / 365.25)} years`;
}
const ago = (iso) => (iso ? `${duration((Date.now() - Date.parse(iso)) / 1000)} ago` : '');
const inTime = (iso) => (iso ? `in ${duration((Date.parse(iso) - Date.now()) / 1000)}` : '');
const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

async function api(path, { method = 'GET', body } = {}) {
  const r = await fetch(`/api/v1${path}`, { method, credentials: 'same-origin', headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (r.status === 401 && path !== '/login' && !path.startsWith('/setup')) {
    state.user = null;
    renderLogin();
    throw new Error('Authentication required');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `${r.status}`);
  return data;
}

function toast(text, kind = '') {
  let box = document.querySelector('.toasts');
  if (!box) (box = document.createElement('div')), (box.className = 'toasts'), document.body.append(box);
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = text;
  box.append(t);
  setTimeout(() => t.remove(), 5000);
}

// ---- state and routing
const state = { user: null, status: null, timer: null, dirty: false };
const PAGES = {
  '/activity': { title: 'Activity', render: activityPage },
  '/library': { title: 'Library', render: libraryPage },
  '/downloads': { title: 'Downloads', render: downloadsPage },
  '/settings/general': { title: 'General', render: generalPage, form: true },
  '/settings/connections': { title: 'Connections', render: connectionsPage, form: true },
  '/settings/features': { title: 'Features', render: featuresPage, form: true },
  '/settings/notifications': { title: 'Notifications', render: notificationsPage, form: true },
  '/system/status': { title: 'Status', render: statusPage },
  '/system/tasks': { title: 'Tasks', render: tasksPage },
  '/system/logs': { title: 'Logs', render: logsPage },
};
const NAV = [
  { path: '/activity', label: 'Activity', icon: 'activity' },
  { path: '/library', label: 'Library', icon: 'library' },
  { path: '/downloads', label: 'Downloads', icon: 'downloads' },
  { path: '/settings', label: 'Settings', icon: 'settings', sub: [['/settings/general', 'General'], ['/settings/connections', 'Connections'], ['/settings/features', 'Features'], ['/settings/notifications', 'Notifications']] },
  { path: '/system', label: 'System', icon: 'system', sub: [['/system/status', 'Status'], ['/system/tasks', 'Tasks'], ['/system/logs', 'Logs']] },
];
const route = () => {
  const p = location.pathname.replace(/\/+$/, '');
  if (PAGES[p]) return p;
  if (p === '/settings') return '/settings/general';
  if (p === '/system') return '/system/status';
  return '/activity';
};
function go(path) {
  if (state.dirty && !confirm('You have unsaved changes. Leave this page?')) return;
  state.dirty = false;
  history.pushState(null, '', path);
  document.body.classList.remove('nav-open');
  show();
}
addEventListener('popstate', () => show());
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-go]');
  if (a && !e.metaKey && !e.ctrlKey) (e.preventDefault(), go(a.getAttribute('href')));
});

// ---- the frame
function frame() {
  const p = route();
  const health = state.status?.health ?? [];
  const errors = health.filter((h) => h.level === 'error').length;
  const warnings = health.filter((h) => h.level === 'warning').length;
  const dots = (state.status?.connections ?? []).filter((c) => c.configured).map((c) => `<span class="dot ${c.ok ? 'ok' : 'bad'}" title="${esc(c.name)}: ${c.ok ? `connected${c.version ? ` (${esc(c.version)})` : ''}` : esc(c.detail)}"><i></i>${esc(c.name)}</span>`).join('');
  const nav = NAV.map((n) => {
    const active = p === n.path || p.startsWith(`${n.path}/`);
    const badge = n.path === '/system' && (errors || warnings) ? `<span class="badge ${errors ? 'error' : ''}">${errors + warnings}</span>` : '';
    const sub = n.sub && active ? `<div class="sub">${n.sub.map(([path, label]) => `<a href="${path}" data-go class="${p === path ? 'active' : ''}">${label}</a>`).join('')}</div>` : '';
    return `<a href="${n.sub ? n.sub[0][0] : n.path}" data-go class="${active ? 'active' : ''}">${icon(n.icon)}<span>${n.label}</span>${badge}</a>${sub}`;
  }).join('');
  return `
    <header class="header">
      <button class="menu" aria-label="Menu" onclick="document.body.classList.toggle('nav-open')">${icon('menu')}</button>
      <a class="brand" href="/activity" data-go><img src="/logo.svg" alt="Courierr logo"><span>Courierr</span></a>
      <div class="spacer"></div>
      <div class="dots" id="dots">${dots}</div>
      <div class="user"><span class="hide-phone">${esc(state.user ?? '')}</span><button title="Sign out" aria-label="Sign out" id="signout">${icon('signout')}</button></div>
    </header>
    <nav class="sidebar nav" aria-label="Pages">${nav}</nav>
    <main class="content"><div class="toolbar" id="toolbar"></div><div class="page" id="page"><div class="empty">Loading…</div></div></main>`;
}

function toolbar(buttons) {
  const el = document.getElementById('toolbar');
  const one = (b) => (b === '|' ? '<span class="sep"></span>' : `<button data-act="${b.id}" ${b.disabled ? 'disabled' : ''} title="${esc(b.title ?? b.label)}">${icon(b.icon)}<span>${esc(b.label)}</span></button>`);
  const left = buttons.filter((b) => !b.right);
  const right = buttons.filter((b) => b.right);
  el.innerHTML = left.map(one).join('') + (right.length ? `<div class="right">${right.map(one).join('')}</div>` : '');
  el.onclick = (e) => {
    const btn = e.target.closest('button[data-act]');
    const b = buttons.find((x) => x.id === btn?.dataset.act);
    if (b && !btn.disabled) b.run();
  };
}

async function show() {
  clearInterval(state.timer);
  const p = route();
  const page = PAGES[p];
  document.title = `${page.title} - Courierr`;
  $app.innerHTML = frame();
  document.getElementById('signout').onclick = async () => {
    await api('/logout', { method: 'POST', body: {} }).catch(() => {});
    state.user = null;
    renderLogin();
  };
  const draw = async () => {
    try {
      await page.render(document.getElementById('page'));
    } catch (error) {
      if (error.message !== 'Authentication required') document.getElementById('page').innerHTML = `<div class="section"><span class="status-icon error">${icon('error')}</span> ${esc(error.message)}</div>`;
    }
  };
  await draw();
  if (!page.form) state.timer = setInterval(draw, REFRESH_MS);
}

async function refreshStatus() {
  try {
    state.status = await api('/status');
    const dots = document.getElementById('dots');
    if (dots) {
      const keep = document.querySelector('.sidebar')?.scrollTop;
      const tmp = document.createElement('div');
      tmp.innerHTML = frame();
      dots.innerHTML = tmp.querySelector('#dots').innerHTML;
      document.querySelector('.sidebar').innerHTML = tmp.querySelector('.sidebar').innerHTML;
      if (keep) document.querySelector('.sidebar').scrollTop = keep;
    }
  } catch {
    // Said by the page itself
  }
}

// ---- sign-in
function renderLogin(message = '', note = '') {
  clearInterval(state.timer);
  document.title = 'Sign in - Courierr';
  $app.innerHTML = `
    <div class="login">
      <div class="panel">
        <div class="top"><img src="/logo.svg" alt="Courierr logo"><span>Courierr</span></div>
        <form id="login">
          <input type="text" name="username" placeholder="Username" autocomplete="username" required autofocus aria-label="Username">
          <input type="password" name="password" placeholder="Password" autocomplete="current-password" aria-label="Password">
          <button class="btn primary" type="submit">Sign in</button>
          <div class="err" id="err">${esc(message)}</div>
          <div class="why">${esc(note || 'Sign in with a Jellyfin administrator account.')}</div>
        </form>
      </div>
    </div>`;
  document.getElementById('login').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const r = await api('/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } });
      state.user = r.user;
      start();
    } catch (error) {
      document.getElementById('err').textContent = error.message;
    }
  };
}

// ---- Activity
const KIND = { tracks: ['tracks', 'Unused languages'], downloads: ['downloads', 'Downloads'], subtitles: ['subtitles', 'Subtitles'], jellyseerr: ['request', 'Requests'], jellyfin_deleted: ['trash', 'Deleted'], jellyfin: ['tv', 'Jellyfin'], jellyfin_leaving: ['warning', 'Leaving soon'], jellyfin_security: ['shield', 'Security'], library_upkeep: ['library', 'Library'] };
function kindCell(e) {
  const [ic, label] = KIND[e.kind] ?? ['bell', e.kind];
  const cls = e.level === 'error' ? 'error' : e.level === 'warn' ? 'warning' : '';
  return `<span class="status-icon ${cls}" title="${esc(label)}">${icon(ic)}</span>`;
}
const LANGS = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' });
  } catch {
    return null;
  }
})();
/** A language's name from its code ("rus" → "Russian"). */
function langName(c) {
  if (!c || c === 'untagged') return 'untagged';
  try {
    return LANGS?.of(c) ?? c;
  } catch {
    return c;
  }
}

function passBlock(pass, tracksOn, waiting = 0) {
  if (!tracksOn) return '<p class="muted">Remove unused languages is off (Settings → Features).</p>';
  if (!pass) return '<p class="muted">The first run starts in a moment.</p>';
  const pct = pass.of ? Math.round((pass.at / pass.of) * 100) : 0;
  const lines = [`${pass.at} of ${pass.of} files looked at`, pass.running ? `started ${ago(pass.since)}` : pass.done ? `finished ${ago(pass.done)}` : '', pass.eta ? `about ${inTime(pass.eta).replace('in ', '')} to go` : '', waiting ? `${plural(waiting, 'file')} waiting: still seeding` : ''].filter(Boolean);
  return `<div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div class="bar" style="width:${pct}%"></div><div class="txt">${pct}%</div></div><div class="small muted">${esc(lines.join(' · '))}</div>`;
}
async function activityPage(el) {
  toolbar([{ id: 'refresh', icon: 'refresh', label: 'Refresh', run: () => show() }]);
  const [items, status, held] = await Promise.all([api('/activity?limit=200'), api('/status'), api('/deletions/held')]);
  state.status = status;
  // Needs a look: deletions held for a person, and the health warnings that point at a page
  const look = [
    ...held.map((h) => `<tr><td style="width:36px"><span class="status-icon error">${icon('trash')}</span></td><td><b>${esc(h.names)}</b><div class="small muted">Deleted in Jellyfin, held: many deletions at once. Confirm only if you deleted it.</div></td><td class="num nowrap"><button class="btn primary" data-confirm="${esc(h.id)}">Confirm</button> <button class="btn" data-dismiss="${esc(h.id)}">Keep</button></td></tr>`),
    ...status.health.filter((x) => x.source !== 'Deletions' && x.level !== 'notice').map((x) => `<tr><td style="width:36px"><span class="status-icon ${x.level === 'error' ? 'error' : 'warning'}">${icon(x.level === 'error' ? 'error' : 'warning')}</span></td><td colspan="2">${esc(x.message)}</td></tr>`),
  ].join('');
  const t = status.jobs.tracks;
  const d = status.jobs.downloads;
  const rows = items.map((e) => `<tr><td style="width:36px">${kindCell(e)}</td><td><b>${esc(e.subject)}</b><div class="small muted">${esc(e.text)}</div></td><td class="nowrap muted small" title="${esc(when(e.at))}">${esc(ago(e.at))}</td></tr>`).join('');
  el.innerHTML = `
    ${look ? `<div class="section"><div class="legend">Needs a look</div><table><tbody>${look}</tbody></table></div>` : ''}
    <div class="section"><div class="legend">Queue</div>
      <h3 style="margin:0 0 4px;font-size:15px">Unused languages</h3>${passBlock(t?.pass, !!t, t?.waiting)}
      ${t ? `<p class="small muted" style="margin-top:10px">${t.trimmed ? `${plural(t.trimmed, 'file')} cleaned up so far, ${size(t.freed)} freed.` : 'Nothing removed yet.'}${t.next ? ` Next run ${inTime(t.next)}.` : ''}</p>` : ''}
      ${d ? `<p class="small muted">Downloads: ${plural(d.torrents, 'torrent')} in ${esc(d.client ?? 'the download client')}, ${d.removed} removed so far${d.notImported ? `, <b>${d.notImported} never imported</b> (Downloads)` : ''}.</p>` : ''}
    </div>
    <div class="section"><div class="legend">History</div>
      ${items.length ? `<table><tbody>${rows}</tbody></table>` : '<div class="empty">Nothing yet: what Courierr does shows up here.</div>'}
    </div>`;
  el.querySelectorAll('button[data-confirm]').forEach((b) => (b.onclick = async () => {
    if (!confirm('Remove it from Radarr/Sonarr (after checking it again)?')) return;
    b.disabled = true;
    try {
      await api('/deletions/confirm', { method: 'POST', body: { ids: [b.dataset.confirm] } });
      toast('Confirmed: checked again and removed');
    } catch (error) {
      toast(error.message, 'error');
    }
    show();
  }));
  el.querySelectorAll('button[data-dismiss]').forEach((b) => (b.onclick = async () => {
    await api('/deletions/dismiss', { method: 'POST', body: { ids: [b.dataset.dismiss] } }).catch((e) => toast(e.message, 'error'));
    toast('Kept in Radarr/Sonarr');
    show();
  }));
}

// ---- Library
async function libraryPage(el) {
  toolbar([{ id: 'refresh', icon: 'refresh', label: 'Refresh', run: () => show() }, '|', { id: 'pass', icon: 'play', label: 'Run now', title: 'Look for unused languages now', run: () => runTask('library-pass') }]);
  const lib = await api('/library');
  const freed = lib.trimmed.reduce((n, f) => n + (f.freed || 0), 0);
  const groups = new Map();
  for (const f of lib.trimmed) {
    const key = `${f.title}\u0000${f.instance ?? ''}`;
    const g = groups.get(key) ?? { title: f.title, kind: f.kind, instance: f.instance, files: [], freed: 0, audio: new Set(), subs: new Set(), keptA: new Set(), keptS: new Set(), at: '' };
    g.files.push(f);
    g.freed += f.freed || 0;
    f.dropped.audio.forEach((x) => g.audio.add(x));
    f.dropped.subtitle.forEach((x) => g.subs.add(x));
    f.kept?.audio?.forEach((x) => g.keptA.add(x));
    f.kept?.subtitle?.forEach((x) => g.keptS.add(x));
    if (f.at > g.at) g.at = f.at;
    groups.set(key, g);
  }
  const labels = (set, cls) => [...set].map((x) => `<span class="label ${cls}" title="${esc(x)}">${esc(langName(x))}</span>`).join('');
  const rows = [...groups.values()].sort((a, b) => (a.at < b.at ? 1 : -1)).map((g) => `
    <tr><td><b>${esc(g.title)}</b> <span class="label ghost">${g.kind === 'movie' ? 'Movie' : 'Series'}</span>${g.instance ? ` <span class="label ghost">${esc(g.instance)}</span>` : ''}
      <details class="small muted"><summary>${plural(g.files.length, 'file')}</summary>${g.files.map((f) => `<div>${esc(f.path.split('/').pop())}: ${size(f.freed)}</div>`).join('')}</details></td>
      <td class="hide-phone">${g.audio.size ? `<div>Audio ${labels(g.audio, 'danger')}</div>` : ''}${g.subs.size ? `<div>Subtitles ${labels(g.subs, 'warning')}</div>` : ''}</td>
      <td class="hide-phone">${g.keptA.size ? `<div>Audio ${labels(g.keptA, 'success')}</div>` : ''}${g.keptS.size ? `<div>Subtitles ${labels(g.keptS, 'success')}</div>` : ''}</td>
      <td class="num">${size(g.freed)}</td><td class="nowrap small muted hide-phone">${esc(ago(g.at))}</td></tr>`).join('');
  const failed = lib.failed.map((f) => `<tr><td><b>${esc(f.title ?? '')}</b>${f.instance ? ` <span class="label ghost">${esc(f.instance)}</span>` : ''}<div class="small muted">${esc(f.path.split('/').pop())}</div></td><td title="${esc(f.why)}">${esc(f.reason ?? f.why)}</td><td class="nowrap small muted">${esc(ago(f.at))}</td></tr>`).join('');
  el.innerHTML = `
    <div class="stats">
      <div class="stat"><div class="n">${lib.pass?.trimmed ?? lib.trimmed.length}</div><div class="t">Files cleaned up</div></div>
      <div class="stat"><div class="n">${size(lib.pass?.freed ?? freed)}</div><div class="t">Space freed</div></div>
      <div class="stat" style="border-left-color:${lib.failed.length ? 'var(--warning)' : 'var(--accent)'}"><div class="n">${lib.failed.length}</div><div class="t">Skipped</div></div>
      <div class="stat"><div class="n">${lib.pass ? `${lib.pass.pass?.at ?? 0}/${lib.pass.pass?.of ?? 0}` : 'off'}</div><div class="t">Library run</div></div>
    </div>
    <div class="section"><div class="legend">Library run</div>${passBlock(lib.pass?.pass, lib.on, lib.pass?.waiting)}</div>
    <div class="section"><div class="legend">Cleaned up</div>
      <p class="small muted">Red: audio removed; orange: subtitles removed; green: kept.${(lib.pass?.trimmed ?? 0) > lib.trimmed.length ? ` ${lib.pass.trimmed - lib.trimmed.length} earlier ones are counted above, not listed.` : ''}</p>
      ${rows ? `<table><thead><tr><th>Title</th><th class="hide-phone">Removed</th><th class="hide-phone">Kept</th><th class="num">Freed</th><th class="hide-phone">When</th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">Nothing removed yet.</div>'}
    </div>
    ${failed ? `<div class="section"><div class="legend">Skipped</div><p class="small muted">Tried again once the file changes (an upgrade).</p><table><thead><tr><th>File</th><th>Why</th><th>When</th></tr></thead><tbody>${failed}</tbody></table></div>` : ''}`;
}

// ---- Downloads
const STATES = { downloading: 'Downloading', seeding: 'Seeding', stopped: 'Stopped', finished: 'Finished', queued: 'Queued', checking: 'Checking', error: 'Error' };
const DECISION = { removed: ['success', 'Removed'], remove: ['success', 'Removing'], report: ['warning', 'Never imported'], keep: ['ghost', 'Left alone'] };
async function downloadsPage(el) {
  toolbar([{ id: 'refresh', icon: 'refresh', label: 'Refresh', run: () => show() }, '|', { id: 'check', icon: 'play', label: 'Check now', title: 'Check the downloads now', run: () => runTask('downloads') }]);
  const d = await api('/downloads');
  const rows = d.torrents.map((t) => {
    const [cls, label] = DECISION[t.action] ?? ['ghost', t.action];
    const st = STATES[t.state] ?? t.state ?? '';
    return `<tr><td><b>${esc(t.name)}</b><div class="small muted">${esc(t.folder)}${t.instance ? ` · ${esc(t.instance)}` : ''}${t.outside ? ' · added by hand' : ''}</div></td><td class="num hide-phone">${size(t.size)}</td><td class="hide-phone">${esc(st)}</td><td><span class="label ${cls}">${label}</span>${t.why && t.why.toLowerCase() !== label.toLowerCase() ? `<div class="small muted">${esc(t.why)}</div>` : ''}</td></tr>`;
  }).join('');
  const hist = d.history.map((e) => `<tr><td style="width:36px">${kindCell(e)}</td><td>${esc(e.text)}</td><td class="nowrap small muted">${esc(ago(e.at))}</td></tr>`).join('');
  el.innerHTML = `
    ${d.on ? '' : '<div class="section"><span class="status-icon warning">' + icon('warning') + '</span> Clean up finished downloads is off (Settings → Features).</div>'}
    <div class="stats">
      <div class="stat"><div class="n">${d.torrents.length}</div><div class="t">Torrents in ${esc(d.client ?? 'the client')}</div></div>
      <div class="stat"><div class="n">${d.status?.removed ?? 0}</div><div class="t">Removed</div></div>
      <div class="stat" style="border-left-color:${d.status?.notImported ? 'var(--warning)' : 'var(--accent)'}"><div class="n">${d.status?.notImported ?? 0}</div><div class="t">Never imported</div></div>
    </div>
    <div class="section"><div class="legend">Torrents</div>
      <p class="small muted">A stopped or finished torrent in Radarr’s or Sonarr’s folder whose every video is in the library is removed with its data. One never imported after 2 days is removed too when the library has it in the same or better quality, else reported with the reason.${d.at ? ` Checked ${ago(d.at)}.` : ''}</p>
      ${rows ? `<table><thead><tr><th>Name</th><th class="num hide-phone">Size</th><th class="hide-phone">State</th><th>Courierr</th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">The download client has no torrents.</div>'}
    </div>
    <div class="section"><div class="legend">History</div>${hist ? `<table><tbody>${hist}</tbody></table>` : '<div class="empty">Nothing yet.</div>'}</div>`;
}

// ---- Settings
function themeName() {
  try {
    return localStorage.getItem('courierr-theme') || 'dark';
  } catch {
    return 'dark';
  }
}
function setTheme(t) {
  try {
    localStorage.setItem('courierr-theme', t);
  } catch {
    // This browser keeps nothing
  }
  document.documentElement.dataset.theme = t === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : t;
}
async function generalPage(el) {
  const s = await api('/settings');
  const g = s.general;
  let auth = g.authRequired;
  let checkUpdates = g.checkUpdates;
  let frameFrom = (g.frameFrom ?? []).join(', ');
  const links = { seerrPublicUrl: g.seerrPublicUrl ?? '', jellyfinPublicUrl: g.jellyfinPublicUrl ?? '' };
  const linkLocked = (f) => s.locked.includes(`general.${f}`);
  state.dirty = false;
  const save = async () => {
    try {
      const general = { authRequired: auth, checkUpdates, frameFrom };
      for (const f of Object.keys(links)) if (!linkLocked(f)) general[f] = links[f];
      await api('/settings', { method: 'PUT', body: { general } });
      state.dirty = false;
      toast('Settings saved');
      show();
    } catch (error) {
      toast(error.message, 'error');
    }
  };
  const bar = () => toolbar([{ id: 'save', icon: 'save', label: state.dirty ? 'Save Changes' : 'No Changes', disabled: !state.dirty, run: save }]);
  bar();
  const linkRow = (f, label, found, help) => `<div class="form-group"><label for="g-${f}">${label}</label><div><input type="text" id="g-${f}" value="${esc(links[f])}" placeholder="${esc(found || 'https://…')}" ${linkLocked(f) ? 'disabled' : ''}><div class="help">${linkLocked(f) ? `Set by the environment (${envName('general', f)}).` : help}</div></div></div>`;
  const row = (label, value, help = '') => `<div class="form-group"><label>${label}</label><div><div style="padding-top:6px;color:var(--text-strong)">${value || '<span class="muted">none</span>'}</div>${help ? `<div class="help">${help}</div>` : ''}</div></div>`;
  el.innerHTML = `
    <div class="section"><div class="legend">Security</div>
      ${row('Authentication', 'Jellyfin administrator (login page)', 'Only a Jellyfin administrator can sign in; Jellyfin checks the password.')}
      <div class="form-group"><label for="auth">Authentication Required</label><div><select id="auth"><option value="enabled">Enabled</option><option value="disabledForLocalAddresses">Disabled for Local Addresses</option></select><div class="help">Change which requests authentication is required for. Behind Docker’s port mapping every visitor may look local: do not change unless you understand the risks.</div></div></div>
      <div class="form-group"><label for="frames">Allowed to embed</label><div><input type="text" id="frames" placeholder="http://192.168.1.5:8095" value="${esc(frameFrom)}"><div class="help">Dashboards on another host that may show this page in a frame (Organizr, Homarr), comma separated. One on this same host always may.</div></div></div>
      <div class="form-group"><label for="apikey">API Key</label><div><div style="display:flex;gap:8px;max-width:520px"><input type="password" id="apikey" value="${esc(g.apiKey ?? '')}" placeholder="${g.apiKey ? '' : 'Sign in to see it'}" readonly aria-label="API key"><button class="btn icon-only" id="show-key" title="Show">${icon('info')}</button><button class="btn icon-only danger" id="new-key" title="Regenerate">${icon('refresh')}</button></div><div class="help">For scripts: send it as the X-Api-Key header to /api/v1.</div></div></div>
    </div>
    <div class="section"><div class="legend">Updates</div>
      <div class="form-group"><label for="updates">Check for updates</label><div><label class="check"><input type="checkbox" id="updates" ${checkUpdates ? 'checked' : ''}> Ask GitHub for a newer Courierr every 6 hours</label><div class="help">Only shows “update available” on System → Status; nothing is installed.</div></div></div>
    </div>
    <div class="section"><div class="legend">UI</div>
      <div class="form-group"><label for="theme">Theme</label><div><select id="theme"><option value="dark">Dark</option><option value="light">Light</option><option value="auto">Same as the system</option></select><div class="help">Kept in this browser.</div></div></div>
    </div>
    <div class="section"><div class="legend">Host</div>
      ${row('Port Number', esc(g.port), 'Courierr’s page and its API (/api/v1).')}
      ${row('Time zone', esc(g.timeZone), 'TZ in the environment: times in messages and logs.')}
      ${row('State folder', esc(g.dataDir), 'Settings, the activity list, what each job remembers.')}
      ${row('Log files', esc(g.logs), 'courierr.txt, rotated at 1 MB (five kept).')}
    </div>
    <div class="section"><div class="legend">Links in messages</div>
      ${linkRow('seerrPublicUrl', 'Seerr', g.seerrFoundUrl, 'Where a message’s “View” button points. Empty: Seerr’s Application URL.')}
      ${linkRow('jellyfinPublicUrl', 'Jellyfin', g.jellyfinFoundUrl, 'Where posters load from. Empty: Jellyfin’s external URL in Seerr.')}
    </div>`;
  const sel = document.getElementById('theme');
  sel.value = themeName();
  sel.onchange = () => setTheme(sel.value);
  const a = document.getElementById('auth');
  a.value = auth;
  const dirty = () => ((state.dirty = auth !== g.authRequired || checkUpdates !== g.checkUpdates || frameFrom !== (g.frameFrom ?? []).join(', ') || Object.keys(links).some((f) => links[f] !== (g[f] ?? ''))), bar());
  for (const f of Object.keys(links)) document.getElementById(`g-${f}`).oninput = (e) => ((links[f] = e.target.value), dirty());
  a.onchange = () => ((auth = a.value), dirty());
  document.getElementById('updates').onchange = (e) => ((checkUpdates = e.target.checked), dirty());
  document.getElementById('frames').oninput = (e) => ((frameFrom = e.target.value), dirty());
  const key = document.getElementById('apikey');
  document.getElementById('show-key').onclick = () => (key.type = key.type === 'password' ? 'text' : 'password');
  document.getElementById('new-key').onclick = async () => {
    if (!confirm('Make a new API key? Scripts using the old one stop working.')) return;
    try {
      const r = await api('/settings/apikey', { method: 'POST', body: {} });
      key.value = r.general.apiKey;
      key.type = 'text';
      toast('New API key made');
    } catch (error) {
      toast(error.message, 'error');
    }
  };
}

// ---- connections (Settings → Connections, and the first start's setup): one form per app
const CONN = {
  seerr: { title: 'Seerr', help: 'Everything else is found through Seerr: Radarr, Sonarr and Jellyfin (their addresses and API keys) come from its own settings, and you sign in with Jellyfin.', fields: [
    { name: 'url', label: 'URL', placeholder: 'http://seerr:5055', help: 'As Courierr reaches it (on the same Docker network: the container’s name).' },
    { name: 'apiKey', label: 'API Key', secret: true, help: 'Seerr → Settings → General → API Key. Empty: read from Seerr’s settings.json (mount Seerr’s config folder at /seerr, read-only), so a new key is followed.' },
  ] },
  bazarr: { title: 'Bazarr', help: 'Its language profiles decide which tracks a file keeps and which subtitles Jellyfin prefers.', fields: [
    { name: 'url', label: 'URL', placeholder: 'http://bazarr:6767' },
    { name: 'apiKey', label: 'API Key', secret: true, help: 'Empty: read from Bazarr’s config.yaml (mount Bazarr’s config folder at /bazarr, read-only), so a new key is followed.' },
  ] },
  downloadClient: { title: 'Download Client', help: 'The client Radarr and Sonarr download with: for cleaning up finished downloads, and so a file still seeding isn’t touched. Transmission and qBittorrent work today.', fields: [
    { name: 'type', label: 'Client', select: true },
    { name: 'url', label: 'URL', placeholder: 'http://transmission:9091 or http://qbittorrent:8080' },
    { name: 'username', label: 'Username' },
    { name: 'password', label: 'Password', secret: true, help: 'Empty: read from Radarr’s own settings (mount Radarr’s config folder at /radarr, or Sonarr’s at /sonarr, read-only), so a new one is followed.' },
  ] },
  mqtt: { title: 'MQTT', help: 'For Home Assistant: readable messages on arr/notify, events on arr/event/…, and the arr sensors (Settings → Features).', fields: [
    { name: 'url', label: 'URL', placeholder: 'mqtt://192.168.1.10:1883' },
    { name: 'username', label: 'Username' },
    { name: 'password', label: 'Password', secret: true },
  ] },
};
const WHOLE = ['mqtt', 'downloadClient'];
const envName = (section, field) => `COURIERR__${section.toUpperCase()}__${(WHOLE.includes(section) ? 'url' : field).toUpperCase()}`;
const isLocked = (s, section, field) => s.locked.includes(section) || s.locked.includes(`${section}.${field}`);
const allLocked = (s, section) => CONN[section].fields.every((f) => isLocked(s, section, f.name));

/** One app's form: what the environment sets is shown locked, a secret masked. */
function connForm(s, section, { optional = false } = {}) {
  const c = CONN[section];
  const v = s[section] ?? {};
  const rows = c.fields.map((f) => {
    const lock = isLocked(s, section, f.name);
    const id = `${section}-${f.name}`;
    const input = f.select
      ? `<select id="${id}" ${lock ? 'disabled' : ''}><option value="">None</option>${Object.entries(s.clientTypes).map(([k, n]) => `<option value="${k}" ${v.type === k ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`
      : `<input type="${f.secret ? 'password' : 'text'}" id="${id}" value="${esc(v[f.name] ?? '')}" placeholder="${esc(f.secret && s.keyFiles[section] ? `Read from ${section === 'downloadClient' ? s.keyFiles[section] : c.title}’s own settings` : (f.placeholder ?? ''))}" autocomplete="${f.secret ? 'new-password' : 'off'}" ${lock ? 'disabled' : ''}>`;
    const help = lock ? `Set by the environment (${envName(section, f.name)}).` : esc(f.help ?? '');
    return `<div class="form-group"><label for="${id}">${f.label}</label><div>${input}${help ? `<div class="help">${help}</div>` : ''}</div></div>`;
  }).join('');
  const buttons = `<div class="form-group"><label></label><div style="display:flex;gap:10px"><button class="btn" data-test="${section}">Test</button>${allLocked(s, section) ? '' : `<button class="btn primary" data-save="${section}">Save</button>`}</div></div>`;
  return `<div class="section" data-conn="${section}"><div class="legend">${c.title}${optional ? ' <span class="label ghost">optional</span>' : ''}</div><p class="small muted">${esc(c.help)}</p>${rows}${buttons}</div>`;
}

/** What a form says (the environment's fields left out: they stay as it sets them); null for an optional app left empty. */
function readConn(s, section) {
  const out = {};
  for (const f of CONN[section].fields) if (!isLocked(s, section, f.name)) out[f.name] = document.getElementById(`${section}-${f.name}`).value;
  if (section === 'downloadClient' && !isLocked(s, section, 'type') && !out.type) return null;
  if (['bazarr', 'mqtt'].includes(section) && !isLocked(s, section, 'url') && !out.url.trim()) return null;
  return out;
}

/** What Courierr found for the apps not set yet, filled into their forms: only a password is left to type. */
async function fillFound(el, s) {
  const found = await api('/connections/found').catch(() => ({}));
  for (const [section, f] of Object.entries(found)) {
    const box = el.querySelector(`[data-conn="${section}"]`);
    // Gone (another page by now), or already being typed in
    if (!f || !box?.isConnected || [...box.querySelectorAll('input, select')].some((i) => i.value)) continue;
    for (const name of ['type', 'url', 'username']) if (f[name]) box.querySelector(`#${section}-${name}`).value = f[name];
    const what = section === 'downloadClient' ? s.clientTypes[f.type] : CONN[section].title;
    const left = section === 'bazarr' ? (f.keyFromFile ? 'Press Save to use it.' : 'Type its API key and press Save.') : f.needsLogin ? 'Type its login and press Save.' : 'Press Save to use it.';
    box.querySelector('p').insertAdjacentHTML('afterend', `<p class="small"><span class="label success">Found</span> ${esc(what)} ${f.from ? `in ${esc(f.from)}’s settings` : 'on your network'}. ${left}</p>`);
  }
}

async function connectionsPage(el) {
  toolbar([{ id: 'refresh', icon: 'refresh', label: 'Refresh', run: () => show() }]);
  const [status, s] = await Promise.all([api('/status'), api('/settings')]);
  const FROM = { Seerr: 'Below', Jellyfin: 'Seerr’s settings', Sonarr: 'Seerr’s settings', Radarr: 'Seerr’s settings', Bazarr: 'Below', MQTT: 'Below' };
  const rows = status.connections.map((c) => `<tr><td style="width:30px"><span class="status-icon ${c.configured ? (c.ok ? 'ok' : 'error') : ''}">${icon(c.configured ? (c.ok ? 'ok' : 'error') : 'info')}</span></td><td><b>${esc(c.name)}</b>${c.version ? ` <span class="muted small">${esc(c.version)}</span>` : ''}<div class="small muted">${c.configured ? esc(c.where ?? '') : 'not set up'}</div></td><td class="hide-phone small">${esc(c.fromSeerr ? 'Seerr’s settings' : (FROM[c.name] ?? 'Below'))}</td><td class="small">${c.configured ? (c.ok ? '<span class="label success">Connected</span>' : `<span class="label danger">Failing</span> ${esc(c.detail)}`) : '<span class="label ghost">Not set up</span>'}</td></tr>`).join('');
  el.innerHTML = `
    <div class="section"><div class="legend">Apps</div>
      <p class="small muted">Where Courierr finds each app. Radarr, Sonarr and Jellyfin are read from Seerr’s own settings; the others are set below, or in Courierr’s environment (README, “Settings”), which then locks them here. No key is ever shown.</p>
      <table><thead><tr><th></th><th>App</th><th class="hide-phone">Set in</th><th>State</th></tr></thead><tbody>${rows}</tbody></table>
    </div>
    ${connForm(s, 'seerr')}${connForm(s, 'bazarr', { optional: true })}${connForm(s, 'downloadClient', { optional: true })}${connForm(s, 'mqtt', { optional: true })}`;
  el.querySelectorAll('[data-test]').forEach((b) => (b.onclick = async () => {
    try {
      toast((await api('/connections/test', { method: 'POST', body: { kind: b.dataset.test, value: readConn(s, b.dataset.test) } })).message);
    } catch (error) {
      toast(error.message, 'error');
    }
  }));
  el.querySelectorAll('[data-save]').forEach((b) => (b.onclick = async () => {
    const section = b.dataset.save;
    try {
      await api('/settings', { method: 'PUT', body: { [section]: readConn(s, section) } });
      toast(`${CONN[section].title} saved: applied now`);
      show();
    } catch (error) {
      toast(error.message, 'error');
    }
  }));
  fillFound(el, s);
}

// ---- the first start: Seerr isn't set up, so nobody can sign in yet. The token from Courierr's log opens the setup
function renderSetup(message = '') {
  clearInterval(state.timer);
  document.title = 'Set up - Courierr';
  $app.innerHTML = `
    <div class="login">
      <div class="panel">
        <div class="top"><img src="/logo.svg" alt="Courierr logo"><span>Courierr</span></div>
        <form id="token">
          <div class="why" style="text-align:left">Welcome. Courierr isn’t set up yet. To show it’s you, enter the setup token from Courierr’s log: <code>docker logs courierr</code>. (With Seerr’s config folder mounted at <code>/seerr</code>, it sets itself up.)</div>
          <input type="text" name="token" placeholder="Setup token" autocomplete="off" required autofocus aria-label="Setup token">
          <button class="btn primary" type="submit">Continue</button>
          <div class="err" id="err">${esc(message)}</div>
        </form>
      </div>
    </div>`;
  document.getElementById('token').onsubmit = async (e) => {
    e.preventDefault();
    const token = new FormData(e.target).get('token').trim();
    try {
      const s = await api('/setup/check', { method: 'POST', body: { token } });
      // Something answered on the usual names: one step to confirm it; else the forms
      if (Object.values(s.found ?? {}).some(Boolean)) setupFound(token, s);
      else setupSteps(token, s);
    } catch (error) {
      document.getElementById('err').textContent = error.message;
    }
  };
}

// What answered on the usual names (discover.mjs), to confirm in one step: only what's missing is asked
function setupFound(token, s) {
  const f = s.found ?? {};
  const NAMES = { seerr: 'Seerr', bazarr: 'Bazarr', downloadClient: 'Download client', mqtt: 'MQTT' };
  const input = (id, label, { secret = false, placeholder = '' } = {}) => `<div class="form-group"><label for="${id}">${label}</label><div><input type="${secret ? 'password' : 'text'}" id="${id}" placeholder="${esc(placeholder)}" autocomplete="${secret ? 'new-password' : 'off'}"></div></div>`;
  const row = (k, what, asks = '', optional = true) => `<div class="section"><div class="legend">${optional ? `<label style="display:inline-flex;gap:8px;align-items:center"><input type="checkbox" id="use-${k}" checked> ${NAMES[k]}</label>` : NAMES[k]}</div><p class="small muted">${what}</p>${asks}</div>`;
  const parts = [];
  const set = (k) => allLocked(s, k) || (k === 'seerr' ? !!s.seerr?.url : !!s[k]);
  if (set('seerr')) parts.push(row('seerr', 'Already set (the environment or a saved value).', '', false));
  else if (f.seerr) parts.push(row('seerr', `Found at <b>${esc(f.seerr.url)}</b>${f.seerr.version ? ` (version ${esc(f.seerr.version)})` : ''}.${s.keyFiles?.seerr ? ' Its API key is read from its settings.json.' : ''}`, s.keyFiles?.seerr ? '' : input('lg-seerr-key', 'API Key', { secret: true, placeholder: 'Seerr → Settings → General' }), false));
  else parts.push(row('seerr', 'Not found on the usual names.', `${input('lg-seerr-url', 'URL', { placeholder: 'http://seerr:5055' })}${s.keyFiles?.seerr ? '' : input('lg-seerr-key', 'API Key', { secret: true, placeholder: 'Seerr → Settings → General' })}`, false));
  if (f.bazarr) parts.push(row('bazarr', `Found at <b>${esc(f.bazarr.url)}</b>.${f.bazarr.keyFromFile ? ' Its API key is read from its config.yaml.' : ''}`, f.bazarr.keyFromFile ? '' : input('lg-bazarr-key', 'API Key', { secret: true, placeholder: 'Bazarr → Settings → General' })));
  if (f.downloadClient) parts.push(row('downloadClient', `${esc(s.clientTypes[f.downloadClient.type] ?? f.downloadClient.type)} found at <b>${esc(f.downloadClient.url)}</b>.${f.downloadClient.from ? ` Its login is read from ${esc(f.downloadClient.from)}’s settings.` : ''}`, f.downloadClient.needsLogin ? input('lg-dc-user', 'Username') + input('lg-dc-pass', 'Password', { secret: true }) : ''));
  if (f.mqtt) parts.push(row('mqtt', `A broker found at <b>${esc(f.mqtt.url.replace(/^mqtt:\/\//, ''))}</b>.`, f.mqtt.needsLogin ? input('lg-mqtt-user', 'Username') + input('lg-mqtt-pass', 'Password', { secret: true }) : ''));
  const missing = Object.keys(NAMES).filter((k) => k !== 'seerr' && !f[k] && !set(k)).map((k) => NAMES[k]);
  $app.innerHTML = `<div class="login"><div class="panel wide"><div class="top"><img src="/logo.svg" alt="Courierr logo"><span>Found on your network</span></div><div class="steps">
    ${parts.join('')}
    ${missing.length ? `<p class="small muted">Not found: ${esc(missing.join(', '))}. Add ${missing.length > 1 ? 'them' : 'it'} later in Settings → Connections if you use ${missing.length > 1 ? 'them' : 'it'}.</p>` : ''}
    <div class="actions"><button class="btn" id="manual">Set up by hand</button><button class="btn primary" id="good">Looks good</button></div></div></div></div>`;
  const val = (id) => document.getElementById(id)?.value ?? '';
  const used = (k) => document.getElementById(`use-${k}`)?.checked !== false;
  document.getElementById('manual').onclick = () => {
    // The forms, filled with what was found
    if (f.seerr && !set('seerr')) s.seerr = { ...(s.seerr ?? {}), url: f.seerr.url };
    if (f.bazarr) s.bazarr = { ...(s.bazarr ?? {}), url: f.bazarr.url };
    if (f.downloadClient) s.downloadClient = { ...(s.downloadClient ?? {}), type: f.downloadClient.type, url: f.downloadClient.url };
    if (f.mqtt) s.mqtt = { ...(s.mqtt ?? {}), url: f.mqtt.url };
    setupSteps(token, s);
  };
  document.getElementById('good').onclick = async () => {
    const body = { token };
    if (!set('seerr')) body.seerr = { url: f.seerr?.url ?? val('lg-seerr-url'), apiKey: val('lg-seerr-key') };
    if (f.bazarr && used('bazarr')) body.bazarr = { url: f.bazarr.url, apiKey: val('lg-bazarr-key') };
    if (f.downloadClient && used('downloadClient')) body.downloadClient = { type: f.downloadClient.type, url: f.downloadClient.url, username: val('lg-dc-user'), password: val('lg-dc-pass') };
    if (f.mqtt && used('mqtt')) body.mqtt = { url: f.mqtt.url, username: val('lg-mqtt-user'), password: val('lg-mqtt-pass') };
    try {
      await api('/setup', { method: 'POST', body });
      renderLogin('', 'Courierr is set up. Sign in with a Jellyfin administrator account.');
    } catch (error) {
      toast(error.message, 'error');
    }
  };
}

function setupSteps(token, s) {
  const page = (title, body, buttons) => {
    $app.innerHTML = `<div class="login"><div class="panel wide"><div class="top"><img src="/logo.svg" alt="Courierr logo"><span>${title}</span></div><div class="steps">${body}<div class="actions">${buttons}</div></div></div></div>`;
    $app.querySelectorAll('[data-test]').forEach((b) => (b.onclick = async () => {
      try {
        toast((await api('/setup/test', { method: 'POST', body: { token, kind: b.dataset.test, value: readConn(s, b.dataset.test) } })).message);
      } catch (error) {
        toast(error.message, 'error');
      }
    }));
    // No Save buttons in the setup: everything is saved at the end
    $app.querySelectorAll('[data-save]').forEach((b) => b.remove());
  };
  const values = {};
  const keep = (sections) => sections.forEach((k) => ((values[k] = readConn(s, k)), (s[k] = values[k] ? { ...s[k], ...values[k] } : s[k])));
  const seerrStep = () => {
    page('1 of 2: Seerr', connForm(s, 'seerr'), '<button class="btn primary" id="next">Next</button>');
    document.getElementById('next').onclick = async () => {
      try {
        const r = await api('/setup/test', { method: 'POST', body: { token, kind: 'seerr', value: readConn(s, 'seerr') } });
        toast(r.message);
        keep(['seerr']);
        restStep();
      } catch (error) {
        toast(error.message, 'error');
      }
    };
  };
  const restStep = () => {
    const g = s.general;
    const link = (f, label, help) => `<div class="form-group"><label for="g-${f}">${label}</label><div><input type="text" id="g-${f}" value="${esc(g[f] ?? '')}" placeholder="https://…" ${s.locked.includes(`general.${f}`) ? 'disabled' : ''}><div class="help">${s.locked.includes(`general.${f}`) ? `Set by the environment (${envName('general', f)}).` : help}</div></div></div>`;
    page('2 of 2: The rest, if you use them',
      `${connForm(s, 'bazarr', { optional: true })}${connForm(s, 'downloadClient', { optional: true })}${connForm(s, 'mqtt', { optional: true })}
      <div class="section"><div class="legend">Links in messages <span class="label ghost">optional</span></div>
        ${link('seerrPublicUrl', 'Seerr', 'Where a message’s “View” button points. Empty: Seerr’s Application URL.')}
        ${link('jellyfinPublicUrl', 'Jellyfin', 'Where posters load from. Empty: Jellyfin’s external URL in Seerr.')}
      </div>`,
      '<button class="btn" id="back">Back</button><button class="btn primary" id="finish">Finish</button>');
    document.getElementById('back').onclick = () => (keep(['bazarr', 'downloadClient', 'mqtt']), seerrStep());
    document.getElementById('finish').onclick = async () => {
      keep(['bazarr', 'downloadClient', 'mqtt']);
      const general = {};
      for (const f of ['seerrPublicUrl', 'jellyfinPublicUrl']) if (!s.locked.includes(`general.${f}`)) general[f] = document.getElementById(`g-${f}`).value;
      try {
        const body = { token, general };
        for (const k of ['seerr', 'bazarr', 'downloadClient', 'mqtt']) if (!allLocked(s, k)) body[k] = values[k];
        await api('/setup', { method: 'POST', body });
        renderLogin('', 'Courierr is set up. Sign in with a Jellyfin administrator account.');
      } catch (error) {
        toast(error.message, 'error');
      }
    };
  };
  seerrStep();
}

let draft = null;
async function featuresPage(el) {
  const s = await api('/settings');
  draft = { ...s.features };
  state.dirty = false;
  const save = async () => {
    try {
      await api('/settings', { method: 'PUT', body: { features: draft } });
      state.dirty = false;
      toast('Settings saved: applied now');
      show();
    } catch (error) {
      toast(error.message, 'error');
    }
  };
  const bar = () => toolbar([{ id: 'save', icon: 'save', label: state.dirty ? 'Save Changes' : 'No Changes', disabled: !state.dirty, run: save }]);
  bar();
  const groups = [
    ['Notifications', ['notifications', 'haSensors']],
    ['Keep the apps in step', ['cleanupOnDelete', 'cleanupDryRun', 'trimTracks', 'setSubtitles', 'cleanupDownloads']],
  ];
  el.innerHTML = groups.map(([title, keys]) => `<div class="section"><div class="legend">${title}</div>${keys.map((k) => {
    const f = s.featureInfo[k];
    const off = !f.available;
    return `<div class="form-group"><label for="f-${k}">${esc(f.label)}</label><div><label class="check ${off ? 'disabled' : ''}"><input type="checkbox" id="f-${k}" data-k="${k}" ${draft[k] ? 'checked' : ''} ${off ? 'disabled' : ''}> ${draft[k] ? 'On' : 'Off'}</label>${f.destructive ? ' <span class="label warning">changes files</span>' : ''}<div class="help">${esc(f.help)}</div>${off ? `<div class="help warn">Needs ${f.needs === 'bazarr' ? 'Bazarr' : 'a download client'} (Settings → Connections).</div>` : ''}</div></div>`;
  }).join('')}</div>`).join('');
  el.querySelectorAll('input[data-k]').forEach((cb) => {
    cb.onchange = () => {
      draft[cb.dataset.k] = cb.checked;
      cb.parentElement.lastChild.textContent = ` ${cb.checked ? 'On' : 'Off'}`;
      state.dirty = Object.keys(draft).some((k) => draft[k] !== s.features[k]);
      bar();
    };
  });
}

async function notificationsPage(el) {
  toolbar([]);
  const s = await api('/settings');
  const tiles = s.notifications.map((c, i) => `<div class="tile" data-i="${i}" tabindex="0" role="button"><div class="name">${esc(c.name)}</div><span class="label ${c.enabled ? 'success' : 'ghost'}">${c.enabled ? 'Enabled' : 'Disabled'}</span> <span class="label info">${esc(s.notifierTypes[c.type]?.label ?? c.type)}</span></div>`).join('');
  const mqtt = s.general.mqtt ? `<div class="tile" style="cursor:default"><div class="name">MQTT · Home Assistant</div><span class="label ${s.features.notifications ? 'success' : 'ghost'}">arr/notify</span> <span class="label ${s.features.haSensors ? 'success' : 'ghost'}">sensors</span> <div class="small muted" style="margin-top:6px">Settings → Connections</div></div>` : '';
  el.innerHTML = `
    <div class="section"><div class="legend">Connections</div>
      <p class="small muted">Every readable message goes to each enabled connection${s.general.mqtt ? ' and to MQTT' : ''}${s.features.notifications ? '' : ' <b>once Readable notifications is on (Settings → Features)</b>'}. Everything also shows in Activity, with or without notifications.</p>
      <div class="tiles">${mqtt}${tiles}<div class="tile add" id="add" tabindex="0" role="button" aria-label="Add a connection">${icon('plus')}</div></div>
    </div>`;
  el.querySelectorAll('.tile[data-i]').forEach((t) => (t.onclick = () => editConnection(s, Number(t.dataset.i))));
  document.getElementById('add').onclick = () => chooseType(s);
}

function modal(title, body, footer) {
  const o = document.createElement('div');
  o.className = 'overlay';
  o.innerHTML = `<div class="modal" role="dialog" aria-label="${esc(title)}"><header><span>${esc(title)}</span><button aria-label="Close">×</button></header><div class="body">${body}</div>${footer ? `<footer>${footer}</footer>` : ''}</div>`;
  const close = () => o.remove();
  o.querySelector('header button').onclick = close;
  o.onclick = (e) => e.target === o && close();
  document.body.append(o);
  return { el: o, close };
}

function chooseType(s) {
  const m = modal('Add Connection', `<div class="tiles">${Object.entries(s.notifierTypes).map(([k, t]) => `<div class="tile" data-t="${k}" tabindex="0" role="button" style="width:200px;min-height:60px"><div class="name">${esc(t.label)}</div></div>`).join('')}</div><p class="small muted">Apprise’s API server reaches e-mail and many more services through one connection.</p>`);
  m.el.querySelectorAll('.tile[data-t]').forEach((t) => (t.onclick = () => (m.close(), editConnection(s, -1, t.dataset.t))));
}

function editConnection(s, index, type) {
  const c = index >= 0 ? s.notifications[index] : { type, name: s.notifierTypes[type].label, enabled: true, fields: {} };
  const t = s.notifierTypes[c.type];
  const body = `
    <div class="form-group"><label for="c-name">Name</label><div><input type="text" id="c-name" value="${esc(c.name)}"></div></div>
    <div class="form-group"><label>Enable</label><div><label class="check"><input type="checkbox" id="c-on" ${c.enabled ? 'checked' : ''}> Send messages here</label></div></div>
    ${t.fields.map((f) => `<div class="form-group"><label for="c-${f.name}">${esc(f.label)}</label><div><input type="${f.secret ? 'password' : 'text'}" id="c-${f.name}" value="${esc(c.fields[f.name] ?? '')}" placeholder="${esc(f.placeholder ?? (f.required ? '' : 'optional'))}" autocomplete="off">${f.secret ? '<div class="help">Kept in Courierr’s settings, never shown again.</div>' : ''}</div></div>`).join('')}`;
  const footer = `<div class="left">${index >= 0 ? '<button class="btn danger" id="c-del">Delete</button>' : ''}</div><button class="btn" id="c-test">Test</button><button class="btn" id="c-cancel">Cancel</button><button class="btn primary" id="c-save">Save</button>`;
  const m = modal(`${index >= 0 ? 'Edit' : 'Add'} Connection - ${t.label}`, body, footer);
  const read = () => ({ id: c.id, type: c.type, name: m.el.querySelector('#c-name').value, enabled: m.el.querySelector('#c-on').checked, fields: Object.fromEntries(t.fields.map((f) => [f.name, m.el.querySelector(`#c-${f.name}`).value])) });
  const saveAll = async (list) => {
    await api('/settings', { method: 'PUT', body: { notifications: list } });
    m.close();
    show();
  };
  m.el.querySelector('#c-cancel').onclick = m.close;
  m.el.querySelector('#c-test').onclick = async () => {
    try {
      toast((await api('/notifications/test', { method: 'POST', body: { connection: read() } })).message);
    } catch (error) {
      toast(error.message, 'error');
    }
  };
  m.el.querySelector('#c-save').onclick = async () => {
    const list = [...s.notifications];
    if (index >= 0) list[index] = read();
    else list.push(read());
    try {
      await saveAll(list);
      toast('Connection saved');
    } catch (error) {
      toast(error.message, 'error');
    }
  };
  const del = m.el.querySelector('#c-del');
  if (del) del.onclick = async () => confirm(`Delete ${c.name}?`) && saveAll(s.notifications.filter((_, i) => i !== index)).catch((e) => toast(e.message, 'error'));
}

// ---- System
async function statusPage(el) {
  toolbar([{ id: 'refresh', icon: 'refresh', label: 'Refresh', run: () => show() }]);
  const s = await api('/status');
  state.status = s;
  const health = s.health.map((h) => `<tr><td style="width:30px"><span class="status-icon ${h.level}">${icon(h.level === 'notice' ? 'info' : h.level === 'error' ? 'error' : 'warning')}</span></td><td>${esc(h.message)}</td><td class="small muted hide-phone">${esc(h.source)}</td></tr>`).join('');
  const conns = s.connections.filter((c) => c.configured).map((c) => `<tr><td style="width:30px"><span class="status-icon ${c.ok ? 'ok' : 'error'}">${icon(c.ok ? 'ok' : 'error')}</span></td><td><b>${esc(c.name)}</b></td><td class="small">${esc(c.version ?? '')}</td><td class="small muted">${c.ok ? 'Connected' : esc(c.detail)}</td></tr>`).join('');
  const f = s.status?.features ?? s.features;
  el.innerHTML = `
    <div class="section"><div class="legend">Health</div>${health ? `<table><tbody>${health}</tbody></table>` : `<p><span class="status-icon ok">${icon('ok')}</span> No issues with your configuration.</p>`}</div>
    <div class="section"><div class="legend">Connections</div><table><tbody>${conns}</tbody></table></div>
    <div class="section"><div class="legend">About</div><dl class="info-grid">
      <dt>Version</dt><dd>${esc(s.version)}${s.updateAvailable ? ` <span class="label warning">update available: ${esc(s.latest)}</span>` : s.latest ? ' <span class="label success">up to date</span>' : ''}</dd>
      <dt>Features on</dt><dd>${Object.entries(f).filter(([, v]) => v).map(([k]) => `<span class="label accent">${esc(k)}</span>`).join('') || 'none'}</dd>
      <dt>Jellyfin socket</dt><dd>${esc(s.status?.jellyfinSocket ?? '')}</dd>
      <dt>Library read</dt><dd>${esc(ago(s.status?.libraryOk ? new Date(s.status.libraryOk).toISOString() : ''))}</dd>
      <dt>Seerr polled</dt><dd>${esc(ago(s.status?.seerrOk ? new Date(s.status.seerrOk).toISOString() : ''))}</dd>
      <dt>Source</dt><dd><a href="https://github.com/mindtricksdev/courierr" target="_blank" rel="noopener">github.com/mindtricksdev/courierr</a></dd>
    </dl></div>`;
}

async function runTask(id) {
  try {
    const r = await api(`/tasks/${id}`, { method: 'POST', body: {} });
    toast(`Done: ${r.result}`);
    show();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function tasksPage(el) {
  toolbar([{ id: 'refresh', icon: 'refresh', label: 'Refresh', run: () => show() }]);
  const tasks = await api('/tasks');
  el.innerHTML = `<div class="section"><div class="legend">Tasks</div><table><thead><tr><th>Name</th><th class="hide-phone">Last run</th><th>Result</th><th></th></tr></thead><tbody>${tasks.map((t) => `<tr><td>${esc(t.name)}${t.available ? '' : ' <span class="label ghost">feature off</span>'}</td><td class="small muted hide-phone">${esc(t.last ? ago(t.last.at) : 'not since Courierr started')}</td><td class="small">${esc(t.last?.result ?? '')}</td><td class="num"><button class="btn icon-only" data-run="${t.id}" ${t.available ? '' : 'disabled'} title="Run now" aria-label="Run ${esc(t.name)}">${icon('play')}</button></td></tr>`).join('')}</tbody></table></div>`;
  el.querySelectorAll('button[data-run]').forEach((b) => (b.onclick = () => ((b.disabled = true), runTask(b.dataset.run))));
}

let logFilter = '';
async function logsPage(el) {
  toolbar([{ id: 'refresh', icon: 'refresh', label: 'Refresh', run: () => show() }]);
  const lines = await api(`/logs?filter=${encodeURIComponent(logFilter)}`);
  const focused = document.activeElement?.id === 'log-filter';
  el.innerHTML = `<div class="section"><p class="small muted">The last 1000 lines, newest first. The full log is in /config/logs/courierr.txt.</p><div class="filter"><input type="text" id="log-filter" placeholder="Filter (e.g. tracks, downloads, failed)" value="${esc(logFilter)}" aria-label="Filter the log"></div>
    ${lines.length ? `<table><thead><tr><th style="width:30px"></th><th class="hide-phone">Time</th><th>Message</th></tr></thead><tbody>${lines.map((l) => `<tr><td><span class="status-icon ${l.level === 'warn' ? 'warning' : 'notice'}">${icon(l.level === 'warn' ? 'warning' : 'info')}</span></td><td class="nowrap small muted hide-phone">${esc(new Date(l.at).toLocaleTimeString())}</td><td style="font-family:var(--mono);font-size:13px;word-break:break-word">${esc(l.text)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No log lines match.</div>'}</div>`;
  const input = document.getElementById('log-filter');
  if (focused) (input.focus(), input.setSelectionRange(input.value.length, input.value.length));
  let t = null;
  input.oninput = () => {
    clearTimeout(t);
    t = setTimeout(() => ((logFilter = input.value), logsPage(el)), 300);
  };
}

// ---- start
async function start() {
  await refreshStatus();
  await show();
  setInterval(refreshStatus, 15000);
}

(async () => {
  try {
    const a = await (await fetch('/api/v1/auth', { credentials: 'same-origin' })).json();
    if (!a.signedIn) return a.setup ? renderSetup() : renderLogin();
    state.user = a.user;
    start();
  } catch {
    renderLogin('Courierr doesn’t answer.');
  }
})();
