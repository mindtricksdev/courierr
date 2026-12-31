// What Janitorr put in Leaving Soon (library.mjs marks its copies `leaving`), told once per movie or show season, by
// day, what came together in one message: when it goes (Janitorr's own settings), unless someone watches it. Whoever
// asked for it in Seerr gets it on WhatsApp too (the text rides along, outbox.mjs), unless they've watched it all:
// they're the one who can keep it, by playing it.
//
// /config/leaving.json: { "<movie or season>": { since, seen, told, isLate } } (ms: when its copy was first and last
// there, when it was told; isLate: Courierr hadn't looked for a while, so it was there before `since`). One whose copy is
// gone for KEPT is forgotten: watched (it may leave again months later) or deleted. No file yet: what's there already is
// taken as told.
import { readFileSync } from 'node:fs';
import { saveJson } from './files.mjs';
import { matchKeys } from './library/item.mjs';
import { REQUEST } from './seerr/payload.mjs';
import { ago, duration, listed, person, seasonsText, withLink, poster } from './text.mjs';

// Janitorr rebuilds Leaving Soon from scratch: a copy can be away for a moment
const KEPT = 3 * 86400000;
// Movies and shows come a few seconds apart, Jellyfin finds them when it scans
const GATHER = 5 * 60000;
// An app that keeps failing for one: told without its WhatsApp text
const GIVE_UP = 86400000;
// How often "still there" is written down
const SEEN_EVERY = 3600000;
// Looking at least this often, what's new entered it that day
const OFTEN = 86400000;
const DAY = { from: 10, to: 21 };

const capital = (text) => text[0].toUpperCase() + text.slice(1);
const canLeave = (record) => ['Movie', 'Season'].includes(record.type);

/**
 * { jellyfin, seerr, library, notify, log, jellyfinUrl(), hasWhatsApp() (whether its text goes anywhere), ahead(items)
 * (how long before their deletion they got there: janitorr.mjs), file, now } → { check() }: every minute; throws when an
 * app it needs doesn't answer (tried again).
 */
export function leavingSoon({
  jellyfin,
  seerr,
  library,
  notify,
  log,
  jellyfinUrl = () => '',
  hasWhatsApp = () => true,
  ahead = async () => null,
  file = null,
  now = () => Date.now(),
}) {
  let state = null;
  try {
    if (file) state = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // None yet
  }
  const save = () => {
    if (!file) return;
    try {
      saveJson(file, state);
    } catch (error) {
      log(`leaving soon: couldn't keep what was told (${error.message})`);
    }
  };

  /** What's in Leaving Soon now, each as its real item: [{ key, it, title }]. */
  function there() {
    const all = new Map(library.all().map((r) => [r.id, r]));
    const real = new Map();
    for (const r of all.values()) if (!r.leaving && canLeave(r)) for (const k of matchKeys(r, all)) real.set(k, r);
    const out = new Map();
    for (const copy of all.values()) {
      if (!copy.leaving || !canLeave(copy)) continue;
      const realKey = matchKeys(copy, all).find((k) => real.has(k));
      const it = realKey ? real.get(realKey) : copy;
      const show = it.seriesId ? all.get(it.seriesId) : null;
      const key =
        it.type === 'Movie'
          ? `movie:${it.tmdb || it.name}`
          : `show:${show.tvdb || show.tmdb || show.name}:${it.season}`;
      out.set(key, { key, it, show, title: show ? `${show.name} ${seasonsText([it.season])}` : it.name });
    }
    return [...out.values()];
  }

  /**
   * Who asked for it: { to (their email or name in Seerr), name (as messages say it), user (their Jellyfin id), at
   * (when, ms) }, or null.
   */
  async function asker({ it, show }) {
    const tmdb = (show ?? it).tmdb;
    if (!tmdb) return null;
    const media = await seerr.get(`/api/v1/${show ? 'tv' : 'movie'}/${encodeURIComponent(tmdb)}`);
    const isForThis = (r) => !show || r.seasons?.some((s) => s.seasonNumber === it.season);
    const [request] = (media?.mediaInfo?.requests ?? [])
      .filter((r) => r.status !== REQUEST.DECLINED && isForThis(r))
      .sort((a, b) => b.id - a.id);
    if (!request) return null;
    const by = (await seerr.get(`/api/v1/request/${request.id}`))?.requestedBy ?? {};
    const to = by.email || by.displayName || by.username;
    if (!to) return null;
    return {
      to,
      name: person(by.displayName || by.username || to),
      user: by.jellyfinUserId ?? null,
      at: Date.parse(request.createdAt),
    };
  }

  /** The season's episodes in the library, in order (not those a plugin lists as missing: they have no path). */
  const episodesOf = (show, season) =>
    library
      .all()
      .filter((r) => r.type === 'Episode' && r.path && !r.leaving && r.seriesId === show.id && r.season === season)
      .sort((a, b) => a.episode - b.episode);

  /**
   * How far they are: { done, at (once done: when they last watched it, ms), where: "you're on episode 4 of 10" or ''
   * }.
   */
  async function progress({ it, show }, user) {
    if (!user) return { done: false, where: '' };
    const list = show ? episodesOf(show, it.season) : [it];
    if (!list.length) return { done: false, where: '' };
    const ids = list.map((r) => r.id).join(',');
    const answer = await jellyfin.get(
      `/Items?userId=${encodeURIComponent(user)}&Ids=${ids}&EnableUserData=true&EnableImages=false`,
    );
    const data = new Map((answer?.Items ?? []).map((i) => [i.Id, i.UserData ?? {}]));
    const played = (r) => !!data.get(r.id)?.Played;
    const begun = (r) => data.get(r.id)?.PlaybackPositionTicks > 0;
    if (list.every(played)) {
      const dates = list.map((r) => Date.parse(data.get(r.id).LastPlayedDate)).filter(Boolean);
      return { done: true, at: dates.length ? Math.max(...dates) : null, where: '' };
    }
    if (!list.some((r) => played(r) || begun(r))) return { done: false, where: '' };
    if (!show) return { done: false, where: "you've started it" };
    // Where they stopped, else what comes after the last one they saw, else the first they skipped
    const next =
      list.findLast((r) => begun(r) && !played(r)) ??
      list.slice(list.findLastIndex(played) + 1)[0] ??
      list.find((r) => !played(r));
    return { done: false, where: `you're on episode ${next.episode} of ${list.at(-1).episode}` };
  }

  /**
   * When they go: { title: "in 2 weeks", text: "in about 2 weeks" }, "within" it when some may go sooner, "soon" when
   * it isn't known; null: never (Janitorr only rehearses).
   */
  async function whenGone(list) {
    const known = await ahead(list.map(({ key, show }) => ({ isMovie: !show, since: state[key].since })));
    if (known?.never) return null;
    if (!known) return { title: 'soon', text: 'soon' };
    const time = duration(known.ms / 1000);
    return known.isExact && !list.some(({ key }) => state[key].isLate)
      ? { title: `in ${time}`, text: `in about ${time}` }
      : { title: `within ${time}`, text: `within ${time}` };
  }

  /** The WhatsApp text for whoever asked for these; when: whenGone()'s, in a text. */
  function reminder(list, when) {
    if (list.length === 1) {
      const [{ title, it, asked, where }] = list;
      const text = [
        `${title} will be removed ${when} because nobody has watched it lately.`,
        asked && `You requested it ${asked}.`,
        where && `${capital(where)}.`,
        'Play it before then to keep it, or request it again later.',
      ];
      return withLink(text.filter(Boolean).join(' '), it, jellyfinUrl());
    }
    const lines = list.map(({ title, it, asked, where }) => {
      const about = [asked && `requested ${asked}`, where].filter(Boolean).join(', ');
      return withLink(`• ${title}${about ? ` (${about})` : ''}`, it, jellyfinUrl());
    });
    return [
      `These will be removed ${when} because nobody has watched them lately:`,
      ...lines,
      'Play them before then to keep them, or request them again later.',
    ].join('\n');
  }

  const since = (ms) => (ms ? ago((now() - ms) / 1000) : '');

  /** By whom to tell: one message per person, and per whether they still have it to watch ([{ who, done, mine }]). */
  async function byPerson(list) {
    const groups = new Map();
    for (const x of list) {
      let who = null;
      let far = { done: false, where: '' };
      try {
        who = await asker(x);
        if (who) far = await progress(x, who.user);
      } catch (error) {
        if (now() - state[x.key].since < GIVE_UP) throw error;
        log(`leaving soon: ${x.title}: couldn't tell who asked for it (${error.message})`);
        who = null;
      }
      const key = who ? `${who.to} ${far.done}` : '';
      if (!groups.has(key)) groups.set(key, { who, done: far.done, mine: [] });
      groups.get(key).mine.push({ ...x, where: far.where, asked: since(who?.at), watched: since(far.at) });
    }
    return [...groups.values()];
  }

  /** "Requested 4 months ago by Ana, who watched it 3 months ago.", as far as each is known. */
  function requestedBy({ name, done, asked, watched, them }) {
    if (done && asked && asked === watched) return `Requested and watched ${asked} by ${name}.`;
    const by = `Requested ${asked && `${asked} `}by ${name}`;
    if (!done) return hasWhatsApp() ? `${by}, who gets a WhatsApp reminder.` : `${by}.`;
    return watched ? `${by}, who watched ${them} ${watched}.` : `${by}, who has watched ${them}.`;
  }

  /** The message about one person's titles (or nobody's); when: whenGone()'s. */
  function leavingNote({ who, done, mine }, when) {
    const one = mine.length === 1 ? mine[0] : null;
    // When, said once if it's the same for all. If not, each title says when it was requested, none when it was watched
    const shared = (field) => (mine.every((x) => x[field] === mine[0][field]) ? mine[0][field] : '');
    const [asked, watched] = [shared('asked'), shared('watched')];
    const titles = mine.map((x) => (asked || !x.asked ? x.title : `${x.title} (requested ${x.asked})`));
    const message = [
      !one && `${listed(titles)}.`,
      `${one ? 'It' : 'Each'} stays if someone watches it.`,
      who && requestedBy({ name: who.name, done, asked, watched, them: one ? 'it' : 'them' }),
    ];
    return {
      title: `${one ? `${one.title} is` : `${mine.length} titles are`} leaving ${when.title}`,
      message: message.filter(Boolean).join(' '),
      icon: 'mdi:clock-alert-outline',
      color: '#FF9800',
      tag: `jellyfin_leaving ${mine.map((x) => x.key).join(' ')}`,
      group: 'jellyfin_leaving',
      channel: 'Media library',
      ...(one ? { image: poster(one.it, jellyfinUrl()) } : {}),
      ...(who && !done ? { whatsapp_to: who.to, whatsapp_message: reminder(mine, when.text) } : {}),
    };
  }

  async function tell(list) {
    const when = await whenGone(list);
    // (not marked as told: they are once it's for real)
    if (!when) return;
    const groups = await byPerson(list);
    for (const group of groups) group.when = groups.length > 1 ? await whenGone(group.mine) : when;
    if (groups.some((group) => !group.when)) return;
    // Saved first: a crash mid-way never tells it twice
    for (const x of list) state[x.key].told = now();
    save();
    for (const group of groups) await notify(leavingNote(group, group.when));
  }

  /** The library's read before the last one looked at (ms). */
  let lastRead = null;

  /** Writes down what's there now and forgets what's long gone. */
  function track(list, t) {
    const read = library.lastOk();
    const isLate = !(lastRead && read - lastRead < OFTEN);
    lastRead = read;
    const isFirst = !state;
    state ??= {};
    let changed = isFirst;
    for (const { key } of list) {
      if (!state[key]) state[key] = { since: t, seen: t, told: isFirst ? t : null, ...(isLate && { isLate }) };
      else if (t - state[key].seen > SEEN_EVERY) state[key].seen = t;
      else continue;
      changed = true;
    }
    for (const [key, r] of Object.entries(state)) {
      if (t - r.seen <= KEPT) continue;
      delete state[key];
      changed = true;
    }
    if (changed) save();
  }

  let busy = false;
  return {
    async check() {
      // (an app slow to answer: never two rounds at once)
      if (busy || !library.loaded()) return;
      const list = there();
      const t = now();
      track(list, t);
      const news = list.filter((x) => !state[x.key].told);
      if (!news.length) return;
      const hour = new Date(t).getHours();
      const isDay = hour >= DAY.from && hour < DAY.to;
      if (!isDay || news.some((x) => t - state[x.key].since < GATHER)) return;
      busy = true;
      try {
        await tell(news);
      } finally {
        busy = false;
      }
    },
  };
}
