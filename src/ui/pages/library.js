// Library: the files whose unused languages were removed, by movie or show, and those skipped.
import { api } from '../lib/api.js';
import { ago, languageName, plural, size } from '../lib/format.js';
import { REFRESH, SEPARATOR, toolbar } from '../lib/frame.js';
import { cell, empty, esc, label, note, row, section, stat, table } from '../lib/html.js';
import { languagesRun, runTask } from './shared.js';

const runNow = (el) => ({
  id: 'pass',
  icon: 'play',
  label: 'Run now',
  title: 'Look for unused languages now',
  run: () => runTask(el, 'library-pass'),
});

export async function libraryPage(el) {
  toolbar(el, REFRESH, SEPARATOR, runNow(el));
  const { trimmed, failed, pass: job, on: isOn } = await api('/library');
  const run = job?.pass;
  const cleaned = job?.trimmed ?? trimmed.length;
  const freed = job?.freed ?? trimmed.reduce((sum, f) => sum + (f.freed || 0), 0);
  const unlisted = cleaned - trimmed.length;
  const titles = byTitle(trimmed);
  el.innerHTML = `
    <div class="stats">
      ${stat(cleaned, 'Files cleaned up')}
      ${stat(size(freed), 'Space freed')}
      ${stat(failed.length, 'Skipped', { isWarning: failed.length > 0 })}
      ${stat(job ? `${run?.at ?? 0}/${run?.of ?? 0}` : 'off', 'Library run')}
    </div>
    ${section('Library run', languagesRun(run, isOn, job?.waiting))}
    ${section(
      'Cleaned up',
      `${note(
        `Red: audio removed; orange: subtitles removed; green: kept.${
          unlisted > 0 ? ` ${unlisted} earlier ones are counted above, not listed.` : ''
        }`,
      )}
      ${titles.length ? table(titles.map(titleRow), TITLE_COLUMNS) : empty('Nothing removed yet.')}`,
    )}
    ${
      failed.length
        ? section(
            'Skipped',
            note('Tried again once the file changes (an upgrade).') +
              table(failed.map(skippedRow), '<th>File</th><th>Why</th><th>When</th>'),
          )
        : ''
    }`;
}

/** The cleaned files of each movie or show together (one per instance), the latest first. */
function byTitle(files) {
  const all = new Map();
  for (const f of files) {
    const key = JSON.stringify([f.title, f.instance]);
    if (!all.has(key)) all.set(key, { title: f.title, kind: f.kind, instance: f.instance, files: [] });
    all.get(key).files.push(f);
  }
  const languages = (list, which, type) => [...new Set(list.flatMap((f) => f[which]?.[type] ?? []))];
  return [...all.values()]
    .map((t) => ({
      ...t,
      freed: t.files.reduce((sum, f) => sum + (f.freed || 0), 0),
      dropped: { audio: languages(t.files, 'dropped', 'audio'), subtitle: languages(t.files, 'dropped', 'subtitle') },
      kept: { audio: languages(t.files, 'kept', 'audio'), subtitle: languages(t.files, 'kept', 'subtitle') },
      at: t.files.reduce((last, f) => (f.at > last ? f.at : last), ''),
    }))
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

const TITLE_COLUMNS =
  '<th>Title</th><th class="hide-phone">Removed</th><th class="hide-phone">Kept</th>' +
  '<th class="num">Freed</th><th class="hide-phone">When</th>';

const fileName = (path) => esc(path.split('/').pop());
const instanceLabel = (instance) => (instance ? ` ${label(esc(instance))}` : '');

/** Languages as colored labels, their codes on hover: "Audio [Russian]". */
const languageLabels = (what, codes, kind) =>
  codes.length
    ? `<div>${what} ${codes
        .map((c) => `<span class="label ${kind}" title="${esc(c)}">${esc(languageName(c))}</span>`)
        .join('')}</div>`
    : '';

const titleRow = ({ title, kind, instance, files, dropped, kept, freed, at }) =>
  row(
    cell(`<b>${esc(title)}</b> ${label(kind === 'movie' ? 'Movie' : 'Series')}${instanceLabel(instance)}
      <details class="small muted" data-key="${esc(`${title} ${instance ?? ''}`)}">
        <summary>${plural(files.length, 'file')}</summary>
        ${files.map((f) => `<div>${fileName(f.path)}: ${size(f.freed)}</div>`).join('')}
      </details>`),
    cell(
      languageLabels('Audio', dropped.audio, 'danger') + languageLabels('Subtitles', dropped.subtitle, 'warning'),
      'hide-phone',
    ),
    cell(
      languageLabels('Audio', kept.audio, 'success') + languageLabels('Subtitles', kept.subtitle, 'success'),
      'hide-phone',
    ),
    cell(size(freed), 'num'),
    cell(esc(ago(at)), 'nowrap small muted hide-phone'),
  );

const skippedRow = (f) =>
  row(
    cell(`<b>${esc(f.title)}</b>${instanceLabel(f.instance)}<div class="small muted">${fileName(f.path)}</div>`),
    `<td title="${esc(f.why)}">${esc(f.reason ?? f.why)}</td>`,
    cell(esc(ago(f.at)), 'nowrap small muted'),
  );
