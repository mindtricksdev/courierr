// What Courierr can do, each part on or off (Settings → Features).
//
// New installs: readable notifications and the Home Assistant sensors on; everything that deletes or rewrites files off
// until someone ticks it.

/**
 * Each feature: its label and default, the text the page shows under its checkbox (help), whether it deletes or
 * rewrites files (destructive), and the connection it can't work without (needs).
 */
export const FEATURES = {
  notifications: {
    label: 'Readable notifications',
    default: true,
    help: 'Send what happened as ready-to-read messages: on MQTT (arr/notify) and to every notification connection.',
  },
  haSensors: {
    label: 'Home Assistant sensors',
    default: true,
    help: 'Publish the arr sensors (shows, movies, queues, requests) to Home Assistant through MQTT discovery.',
  },
  cleanupOnDelete: {
    label: 'Clean up after deletions in Jellyfin',
    default: false,
    destructive: true,
    help:
      'When something is really deleted in Jellyfin, remove it from Radarr/Sonarr and clear its Seerr request so it ' +
      'can be requested again.',
  },
  cleanupDryRun: {
    label: 'Rehearse that cleanup (dry run)',
    default: false,
    help: 'Check every deletion as above, but remove nothing: the messages say what would have been removed.',
  },
  trimTracks: {
    label: 'Remove unused languages',
    default: false,
    destructive: true,
    needs: 'bazarr',
    help:
      'Remove audio and subtitles in languages you don’t use: subtitles stay in Bazarr’s languages, audio in the ' +
      'original language plus those. An .mkv with no default audio track gets one, for sound in browsers. ' +
      'The new copy is checked before it replaces the file.',
  },
  setSubtitles: {
    label: 'Jellyfin subtitles follow Bazarr',
    default: false,
    needs: 'bazarr',
    help:
      'Set every Jellyfin user’s preferred subtitle language to the first language of Bazarr’s default profile, and ' +
      'keep every user on the Smart subtitle mode: those subtitles come on whenever the audio is in another ' +
      'language, on every title, whatever was playing on it before.',
  },
  cleanupDownloads: {
    label: 'Clean up finished downloads',
    default: false,
    destructive: true,
    needs: 'downloadClient',
    help:
      'Remove stopped or finished torrents (with their data) from the download client once every video in them is in ' +
      'the library, or the library has it in the same or better quality; report the others never imported.',
  },
};
