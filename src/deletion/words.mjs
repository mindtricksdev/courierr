// How the messages about a deletion look, and the words they share.

export const LOOK = { icon: 'mdi:delete-circle', group: 'jellyfin', channel: 'Media library' };
export const GREEN = '#4CAF50';
export const GREY = '#9E9E9E';
export const RED = '#F44336';

/** Why Janitorr removes something (the message's title says it was Janitorr). */
export const UNWATCHED = 'Nobody watched it lately.';

/** Whether what's known of something that went (its log says so, it was leaving soon) makes it Janitorr's doing. */
export const isJanitorrs = ({ inLog, soon }) => inLog || soon;

/** What a check that removes nothing is: a test, or a rehearsal of the cleanup. */
export const rehearsal = (test) => (test ? 'Test' : 'Dry run');

/** The movies and shows of `items`, each once: "Glass Comet", "Harbor Lights". */
export const namesOf = (items) => {
  const names = items.map((i) => (i.type === 'Movie' || i.type === 'Series' ? i.name : i.series));
  return [...new Set(names.map((name) => `"${name}"`))].join(', ');
};
