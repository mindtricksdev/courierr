// The message about the downloads never imported.
import { duration, size } from '../format.mjs';

const PARTLY = 'partly imported';
const nameOf = (d) => d.title ?? d.torrent.name;

/** Why one wasn't imported, as a sentence. */
function reasonOf(d, now) {
  const { done, added } = d.torrent;
  const finished = `finished ${duration((now - (done || added)) / 1000)} ago`;
  if (d.missing) return 'Its files are missing.';
  if (d.reason) return `${d.why === PARTLY ? 'Only part of it is in the library. ' : ''}${d.reason}`;
  if (d.why === PARTLY) return `Only part of it is in the library, ${finished}.`;
  return `${d.outside ? 'Added by hand' : 'Not in the library'}, ${finished}.`;
}

/** The same after a colon, in a list (an app's name keeps its capital). */
const shortReason = (d, now) =>
  reasonOf(d, now)
    .replace(/\.$/, '')
    .replace(/^(Its|Only|Added|Not)\b/, (word) => word.toLowerCase());

/** Where to import them: the instance whose folder they're all in, else Radarr or Sonarr. */
function whereToImport(reports) {
  const apps = new Set(reports.map((d) => d.app));
  const [app] = apps;
  return apps.size === 1 && app ? app : 'Radarr or Sonarr';
}

function aboutOne(d, now, where, client) {
  const name = nameOf(d);
  const was = / seasons \d/.test(name) ? 'were' : 'was';
  const byHand = d.reason ? 'by hand ' : '';
  return {
    title: `${name} ${was} ${d.why === PARTLY ? 'only partly' : 'never'} imported`,
    message: `${reasonOf(d, now)} Import it ${byHand}in ${where}, or remove it from ${client}.`,
  };
}

function aboutSeveral(reports, now, where, client) {
  const lines = reports.map((d) => `• ${nameOf(d)} (${size(d.torrent.size)}): ${shortReason(d, now)}`);
  return {
    title: `${reports.length} downloads were never imported`,
    message: `${lines.join('\n')}\nImport them in ${where}, or remove them from ${client}.`,
  };
}

/**
 * One message for the torrents never imported (rules.mjs's decisions). `client`: its name (Transmission, qBittorrent).
 * One can have a `title` (what it is, instead of the release's name) and a `reason` (../whynot.mjs).
 */
export function reportNote(reports, now, client = 'the download client') {
  const where = whereToImport(reports);
  return {
    ...(reports.length === 1 ? aboutOne(reports[0], now, where, client) : aboutSeveral(reports, now, where, client)),
    icon: 'mdi:download-off',
    color: '#ff9800',
    tag: 'downloads_not_imported',
    group: 'library_upkeep',
    channel: 'Media library',
  };
}
