# Changelog

What changed in each release, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/).

## [3.18.0] - 2027-01-01

### Added
- **Remove unused languages** also marks the original audio as the default track in an `.mkv` where none is. Without
  that mark Jellyfin may send a browser Dolby or DTS sound it can't play: no sound on a laptop, fine on the phone. Files
  already looked at are looked at once more for it.

## [3.17.0] - 2027-01-01

### Changed
- A request is one notification on the phone: "is now available" or "failed" takes the place of "was requested"
  instead of coming next to it, and still makes a sound.
- "Is now available" and a failed request are sent with high priority, so Android shows them at once, not when the
  phone next wakes up.

## [3.16.0] - 2026-12-31

### Added
- **Jellyfin subtitles follow Bazarr** also turns off Jellyfin's **Remember subtitle selections** for every user. It
  remembers a track's number, not its language, so it showed the wrong subtitles once a file got better ones or lost
  some. Each title now starts with the right ones; others picked while watching aren't remembered for the next time.
- A notification that couldn't be sent, because the service wasn't reached or asked to slow down, is sent again for up
  to an hour, in order.

### Changed
- The cleanup after a deletion in Jellyfin removes something only when Radarr's or Sonarr's own history says that its
  file went missing from the disk (or it was Janitorr), and asks everything again right before each removal.
- An `.mkv` with a cover image in it keeps its unused languages: its copy had the cover as a second video track.
- "Is leaving **within** 2 weeks" when Janitorr can delete it sooner, for example when the disk just filled past one of
  its free space levels. While Janitorr only rehearses (`dry-run`), nothing is said.
- "sam finished ..." comes for whoever plays something to its end. It almost never did with Jellyfin 12.
- **Confirm** on a held deletion says what happened.
- Wrong API keys are counted apart from wrong passwords, each once: a widget with an old key keeps nobody else out.
- Playback messages that waited over 10 minutes for the broker aren't sent any more.

### Fixed
- Cleanup after a deletion in Jellyfin:
  - A file deleted in Radarr or Sonarr to get a better one could be taken for a deletion, and the movie or show removed
    with its request while the new file was on its way.
  - A show left with no episode could be removed while Sonarr waits for others of it, or downloads them.
  - A season someone deleted while it was in Leaving Soon was told as removed by Janitorr.
  - Unticking the cleanup didn't stop a removal that waited its turn.
- Unused languages:
  - The first subtitle left in an `.mkv` could be marked as the default one. Its tracks keep their flags as they were.
  - Bazarr's "Spanish (Latino)" and tracks tagged `spl` weren't taken for Spanish, so wanted ones could be removed.
  - After a movie was cleaned up Radarr rescanned every movie, not only that one.
  - A 4K movie could get the Bazarr profile of another title with the same number.
  - An mp4 with chapters was never cleaned up. Those skipped until now are tried again.
- Downloads:
  - qBittorrent 5.2 and later couldn't connect.
  - A video Radarr and Sonarr import but Courierr didn't know as one (`.mpg`, `.iso` and others) wasn't looked for in the
    library before its torrent was removed.
- Messages:
  - A season that was deleted could be announced as "now available".
  - A request deleted in Seerr could keep other seasons' messages from coming.
  - A new Seerr, its requests numbered from 1 again, was taken for the old one.
  - A request for a 4K copy could be announced when the other copy arrived.
  - A movie or show whose title Seerr didn't know yet came without one.
  - A failed sign-in named the wrong user when Jellyfin's language isn't English.
  - Season 0 is "Specials", and one title's message doesn't replace another's any more.
- The page:
  - A Settings page left open on another device could put old settings back, or bring back a deleted connection.
  - Saving one connection cleared what was typed in the others, and opened details closed at every refresh.
  - The connections and the buttons of Notifications work with a keyboard, and leaving a page with unsaved changes asks
    first, also with the browser's Back, Escape in a box, or signing out.
  - A task that ended after you had moved to another page cleared what was typed there.
  - It doesn't wait at every visit for an app that doesn't answer.
  - When Courierr can't be reached, what's on the page stays, with what was opened or scrolled to, and it says that it
    isn't up to date until it is.
- A `settings.json` that can't be read, or only in part, is kept as `settings.json.bad` before a new one is written.
- An app disconnected on the page could be connected again by itself, also after a restart.
- **Jellyfin subtitles follow Bazarr** could set a user's language again after they picked their own, while another user's
  couldn't be changed.
- A `%` in the MQTT address's or the download client's password stopped Courierr without saying why. It says so now.

## [3.15.1] - 2026-12-31

### Fixed
- Janitorr's `leaving-soon` with its name in quotes, or with a space before the colon, was taken as not set, so the
  messages said Janitorr's default, 2 weeks.

### Changed
- When a message can't say how long something has left because Janitorr's settings aren't there or can't be read, the
  container's log says why.

## [3.15.0] - 2026-12-31

### Changed
- How long until Janitorr deletes something comes from Janitorr's own `leaving-soon`, not from its default: set it to
  30 days and the messages say "is leaving in 4 weeks". When there's no certain day, they say "is leaving soon".
- To say when, Courierr reads Janitorr's `application.yml`: mount Janitorr's whole folder (`./janitorr:/janitorr:ro`)
  instead of only its logs. With only the logs, everything else works as before.

## [3.14.0] - 2026-12-31

### Added
- What Janitorr is about to delete: the message says when it was requested, and when whoever requested it watched it:
  "Requested 4 months ago by Ana, who watched it 3 months ago." Several titles requested at different times each say
  their own. The WhatsApp text says when it was requested too: "You requested it 4 months ago."

### Changed
- Its title says when: "Harbor Lights season 2 is leaving in 2 weeks", and the rest is shorter: "It stays if someone
  watches it."

## [3.13.0] - 2026-12-29

### Security
- With **Authentication Required** set to **Disabled for Local Addresses**, a visitor who hadn't signed in could change
  where Courierr connects, and so point it at a server of theirs. The connections, the notifications and who may sign in
  take a signed-in administrator now. There's a **Sign in** button at the top right for them.
- Any Jellyfin user's own token opened Courierr's API, as an administrator's does. Only an administrator's, or a Jellyfin
  API key, does now.
- The first start's setup token isn't in the page's log any more, where a visitor from a local address could read it. It's
  in the container's log only.

### Changed
- An episode deleted from a season that's still airing: only that episode is unmonitored in Sonarr, even when the season
  went with it, and the message says that the next ones will still come.
- No audio track in the original language: all the audio stays.
- A deletion checked just after the whole server restarted waits up to 10 minutes for the apps still starting, instead of
  saying that it couldn't check.
- With **Disabled for Local Addresses** too, the page offers the first start's setup while Seerr isn't set up.

### Fixed
- "is now available" could come as soon as something was requested: a new season of a show whose other seasons are there,
  or a 4K copy of a movie you have in 1080p. Nothing came when it really arrived. A season told too early is told again
  when it's there.
- Original audio tagged with another code of its language (`fil` for Tagalog, for example) could be removed.
- A download could be removed with a video that was never imported, when its name has a word like "Interview" or "Extras".
  Only those in a folder of extras, or much smaller than the main video, count as extras.
- A movie or show that came back to Jellyfin in the same place, while its deletion was still being checked, could be
  removed from Radarr or Sonarr.
- A download whose own file is the library's (imported where it lies) is never removed, even if it's linked elsewhere too.
- An upgrade or a deletion in the last moment of a language cleanup could be undone by the copy of the old file.
- A file with two episodes deleted: both are unmonitored, not only the first (the second was downloaded again).
- Missing episodes that a plugin lists in Jellyfin aren't told as new, nor taken for deleted when they go, nor counted
  as there: a requested season's next episodes are told when they come.
- Foreign subtitles that stayed for want of yours go once Bazarr's file arrives. They used to stay for good.
- `.en.hi.srt` is English for the hearing impaired, not Hindi.
- A show or movie Janitorr removed from a folder not named "Name (Year)" has its Seerr request cleared too.
- A second burst of deletions is asked about, even if the first one's were left waiting in Activity.
- Files whose group Courierr can't give are skipped, instead of copied again at every run.
- Playback and failed logins are followed again after Jellyfin was reinstalled or restored from an older backup.
- Jellyfin not answering doesn't count as a wrong password any more.

## [3.12.2] - 2026-12-29

### Security
- With **Authentication Required** set to **Disabled for Local Addresses**, a visitor who hadn't signed in could make a new
  API key: they never saw it, but the old one stopped working. It takes a signed-in administrator now.

### Fixed
- The **Enable** box of a notification connection can be ticked and unticked again.
- The sign-in form isn't cleared every few seconds after signing out, or once a session ended.
- "Kept in Radarr/Sonarr" is only said when it was: not after an error.
- The setup keeps the links typed in its second step when you go back to the first.
- "You have unsaved changes" isn't asked any more on another page, after leaving a form with the browser's Back.
- A file still seeding keeps waiting when the download client doesn't answer just as something new is imported.

### Changed
- The whole code was reorganised into smaller files, with one format that CI checks. Nothing else works differently.

## [3.12.1] - 2026-12-27

### Fixed
- "Clean up finished downloads" could remove a download that was never imported although your library didn't have all of
  it: several movies in one download that Radarr took for the same one, a file with two episodes, an episode whose title
  has a word like "Interview" or "Trailer", an old video format, or two Sonarrs sharing a folder. Now Radarr or Sonarr has
  to account for every file in it (but 50 MB in all: subtitles, a sample), each for its own movie or episode. At any
  doubt the download stays and you're told why.
- One you picked by hand, or added by hand to Radarr's or Sonarr's folder, is never removed as not needed: you're told.
- A download imported, then replaced by a better one while it was still seeding, isn't told as never imported: it's
  cleaned up, or left alone when Radarr or Sonarr only knows that it was imported.
- An imported download with an episode that isn't, whose title has a word like "Interview", isn't removed.
- A better copy of a movie or an episode nobody requested, replacing the one you had, isn't told again as "New episode"
  or "was added to Jellyfin".
- "was only partly imported" instead of "was never imported" when part of it is in the library.

## [3.12.0] - 2026-12-26

### Changed
- "Clean up finished downloads" also removes a download that was never imported because your library already has it in
  the same or better quality (a 720p that came out before the 1080p), with no message: it's in Activity. Only 2 days
  after it finished, once it's stopped, in Radarr's or Sonarr's folder, sharing no file with another torrent, when Radarr
  or Sonarr says so at that moment and your library's copy is on the disk.
- The other downloads never imported say why ("Sonarr couldn't match its files to episodes."), and are named like the rest:
  "Harbor Lights season 2", not the release's name.

## [3.11.1] - 2026-12-25

### Changed
- The WhatsApp text for something requested before it was released also says when that is: "Released 2 days ago. You
  requested it 5 months ago.", "Will be released in 18 hours. …", and for a movie "Its home release was 2 days ago. …".

## [3.11.0] - 2026-12-25

### Added
- The WhatsApp text reminds whoever asked for something before it was released: "Harbor Lights season 2 is ready to
  watch (3 episodes so far). You requested it 5 months ago, before it was released." (a movie: "before its home
  release"). Anything else reads as before.

## [3.10.0] - 2026-12-25

### Changed
- Something requested before it was released no longer says "It took 5 months": it says how long before, and how soon it
  was ready: "Requested by Ana 5 months before release. Ready 15 hours after it came out." (or "Ready 18 hours early.").
  A movie's release is its digital or disc one, from Radarr. When it's not known, and the movie wasn't in cinemas yet
  either, no time is said. What was out already, or arrived long before its release, still says how long it took.
- The logbook line of an available request says the same as the message.

## [3.9.1] - 2026-12-23

### Added
- "Leaving soon" says who requested it, and whether they get a reminder or have watched it already.

## [3.9.0] - 2026-12-23

### Added
- When something enters Leaving Soon, whoever requested it gets a WhatsApp-ready reminder to play it, with how far they
  are and a link, unless they've watched it all.

### Changed
- "Leaving soon" is told between 10:00 and 21:00, and what comes together is one message. What's already in Leaving Soon
  at the first start of this version isn't told again.

## [3.8.1] - 2026-12-23

### Changed
- The "leaving soon" message no longer explains Janitorr's keep tag.

## [3.8.0] - 2026-12-23

### Added
- With Janitorr's logs folder mounted at `/janitorr` (read-only), a deletion says it was Janitorr's also for shows
  that never get a Leaving Soon copy (those without season folders).

### Changed
- What Janitorr removed says why: "Nobody watched it lately."

## [3.7.0] - 2026-12-23

### Added
- The WhatsApp text ends with a link to what arrived, on Jellyfin's public address: the episode, the season (several
  episodes, or a whole one), the show (several seasons) or the movie.

## [3.6.2] - 2026-12-23

### Changed
- Messages say hours and minutes in full: "Released 2 hours ago.", "It took 1 hour 25 minutes."

## [3.6.1] - 2026-12-23

### Changed
- New episodes are shorter to read: `S2E4 "Salt Marsh" is ready to watch. Released 2 h ago.` The release is always said
  from now ("2 days ago", "2 months ago", "in 2 h"), never as a date.

## [3.6.0] - 2026-12-23

### Added
- An episode that arrives within a day of its release says so in hours: "Officially released 2 h ago.", or "Will be
  released in 2 h." when it's early. Otherwise its date, as before.

### Changed
- A requested movie is one message instead of two ("was added to Jellyfin", then "is now available"): who asked, how
  long it took, what it's about, and the links to Seerr and IMDB. A better copy of it isn't told again.

## [3.5.0] - 2026-12-23

A show you asked for is told the way you watch it.

### Added
- A requested season is told once, when every episode released so far can be watched, also while it's still airing.
  Then each new episode is told as it arrives, with its release date. Both carry the WhatsApp text for whoever asked.
- Several episodes of a requested show that arrive together are one message.
- A new episode's message says when it was released, for every show.

### Changed
- Seerr calls a show available only with the season's last episode. That message no longer comes on top of the
  episode's own, and no longer says the whole show is new.
- A better copy of an episode of a requested show isn't told as a new episode.

## [3.4.0] - 2026-12-22

Nothing to set up: mount Seerr's config folder, open the page, sign in.

### Added
- With Seerr's config folder mounted at `/seerr`, Courierr finds Seerr and connects by itself: no setup token, no
  addresses, no keys. Bazarr too, with its folder at `/bazarr`, and an MQTT broker that needs no password. An app that
  starts later is picked up within half a minute.
- The download client's password doesn't have to be typed either: with Radarr's config folder mounted at `/radarr` (or
  Sonarr's at `/sonarr`), Courierr reads the client and its login from there, each time. Nothing is written to Radarr's
  folder, and a password you change there is followed.
- Settings → Connections fills in what it finds for the apps that aren't set yet. The download client's address and
  username come from Radarr's or Sonarr's settings, also without their folders mounted.
- "Disabled for Local Addresses" also works when the page is opened by a local name (`http://nas:8484`, `nas.local`),
  not only by its address.

### Changed
- A dashboard on the same host (Organizr, Homarr) can show Courierr in a frame without being listed. "Allowed to embed"
  is only for dashboards on another host.
- Bazarr's config folder can be mounted as it is: `config.yaml` is also found in its `config` folder.

### Fixed
- Courierr starting before Seerr or Bazarr (a restart of the whole server, or an update) no longer fills the log and
  System → Status with warnings. An app that doesn't answer is asked again every 30 seconds, not after 10 minutes, and
  is a problem only after 5 minutes. A refused key or a missing setting is still said at once.
- "Unused languages" waits a few minutes for a Radarr or Sonarr that is still starting, instead of leaving its files for
  the next run, 6 hours later.

## [3.3.2] - 2026-12-22

### Changed
- Messages name people who sign in with an email by its first part: "sam is watching Harbor Lights S02E03", not
  "sam@example.com is watching…".
- Playback messages say where, not which app: "On Living Room TV.", not "On Living Room TV (Jellyfin Android TV).". The
  event on MQTT still has the app and the whole user name.
- A TV that only gives its model number is named by its brand ("Philips TV", not "55PUS6501/12"), or just "a TV" when
  the brand isn't known. A name given in Jellyfin → Dashboard → Devices always wins.

## [3.3.1] - 2026-12-22

### Changed
- The logo is drawn like the other \*arr icons: a light disc, a slate shape and one bright core.

### Fixed
- A file someone is watching in Jellyfin (paused too) is no longer replaced under them: it waits for the next run.

## [3.3.0] - 2026-12-22

Every Radarr and Sonarr, a faster first start, shorter messages, and a new logo.

### Added
- Every Radarr and Sonarr instance Seerr knows is used, 4K ones too (before, only the default non-4K one):
  - Unused languages: every instance's files; the original language and the rescan from the instance that has the
    file; Bazarr's profile by IMDb or TVDB id for an instance Bazarr doesn't follow.
  - Cleanup after a deletion in Jellyfin: the item is looked for in every instance. It's removed from each that no
    longer has a file and kept in each that still has one; the Seerr request is cleared only when none still has it.
    The limit of 5 removals an hour counts every instance together. An instance that doesn't answer: nothing removed.
  - Downloads: a torrent in any instance's download folder is the arrs', and imported means in any instance's library.
    If an instance doesn't answer, nothing is reported that round; a torrent fully imported is still removed.
  - The page names the instance in Library and Downloads when there's more than one, and System → Status shows each
    one's health. One instance failing never stops the others.
- The first start finds your apps: it tries the usual container names (Seerr, Jellyseerr, Overseerr, Bazarr,
  Transmission, qBittorrent, Mosquitto) on private addresses only, sends them no key or password, and shows what
  answered in one **Looks good** step that asks only for what's missing.
- Seerr's API key with no typing: mount Seerr's config folder at `/seerr` (read-only) and its key is read from its
  `settings.json` each time, so a new key is followed. The README's quick start is one compose block.
- `docs/screenshots/`: the README's screenshots and the social preview, remade from made-up data only.

### Changed
- The limit of 5 deletions an hour survives a restart: when the last hour's removals happened is kept in `/config`.
- Shorter, plainer messages everywhere: notifications, the page and the log. The title says what happened, the body
  only what it doesn't ("Removed from Radarr, 12 GB freed. You can request it again."), languages by name, no
  "docker logs". Many deletions at once: "Did you delete all of these?", with how many are held. MQTT topics, tags,
  groups and channels are unchanged.
- "Tracks follow Bazarr's languages" is now **Remove unused languages**, the same words on the page and in messages.
  The first run ends with "Library cleaned up: 48 GB freed" and names a skipped file, with its reason in plain words in
  Library. The log's count and the message's no longer disagree after a restart during the first run.
- A new logo: two links locked together.
- The README, the changelog, the tests and the screenshots use made-up titles only.

### Fixed
- A file whose longest track was a dub it removed was refused ("its duration changed"). The copy is now compared with
  where the kept tracks really end in the original, read from its last packets; a copy really cut short is still
  refused, and so is one whose end can't be measured.

## [3.2.0] - 2026-12-21

Settings work like the \*arr apps': on the page first, with the environment as an optional override.

### Breaking
- The old environment names are gone and no longer read (the log says what replaced each one). Set the connections on
  the page, or use the new names:

  | Before | Now |
  |---|---|
  | `SEERR_URL` | `COURIERR__SEERR__URL` |
  | `SEERR_API_KEY` | `COURIERR__SEERR__APIKEY` |
  | `BAZARR_URL` | `COURIERR__BAZARR__URL` |
  | `BAZARR_API_KEY` | `COURIERR__BAZARR__APIKEY` |
  | `DOWNLOAD_CLIENT_URL` | `COURIERR__DOWNLOADCLIENT__URL` |
  | `MQTT_URL` | `COURIERR__MQTT__URL` |
  | `SEERR_PUBLIC_URL` | `COURIERR__GENERAL__SEERRPUBLICURL` |
  | `JELLYFIN_PUBLIC_URL` | `COURIERR__GENERAL__JELLYFINPUBLICURL` |

  Without them, Courierr opens its first-start setup (below), so nothing is lost: enter Seerr there.

### Added
- Settings → Connections holds Seerr, Bazarr, the download client and MQTT, each with a Test button. Settings → General
  holds the links in messages. Changes apply right away: a new Seerr is read, a new broker connected to.
- A first-start setup when Seerr isn't set up: Seerr first, then the rest if you use them. It asks for a one-time token
  from `docker logs courierr`, and closes once Seerr answers with a Jellyfin server.
- Environment overrides named `COURIERR__SECTION__KEY`. A value set there wins and shows locked on the page; its secrets
  are never written to `settings.json`.
- `UMASK`, next to `PUID` and `PGID`.

### Changed
- A saved key or password only goes to the address it was saved for, for Seerr, Bazarr and MQTT too.
- A new Seerr is saved only once it answers with its API key.

## [3.1.2] - 2026-12-21

No change in what Courierr does. Only how it's released:

### Added
- A GitHub Release for every version, with its notes from this changelog.
- The image comes with an SBOM and build provenance.
- SECURITY.md, issue templates, and Dependabot for the workflow and the base image.

### Changed
- CI checks that a version tag matches package.json, and labels the image with that version.

## [3.1.1] - 2026-12-21

### Fixed
- The container stops right away: a stop no longer waits on ffmpeg (its copy is thrown away anyway).
- ffmpeg reads at the lowest best-effort disk priority instead of idle, which a busy disk could starve for minutes.

## [3.1.0] - 2026-12-21

### Breaking
- `TRANSMISSION_URL` is gone. Use `DOWNLOAD_CLIENT_URL` (for example `transmission://user:password@transmission:9091`)
  or set the download client in Settings → Connections.

### Added
- qBittorrent, next to Transmission: Settings → Connections or `DOWNLOAD_CLIENT_URL`.
- Its own logo and icons.

### Changed
- Deletions are never done many at once: a large batch waits for a person to confirm, and they're spaced out. An empty
  root folder counts as "can't tell", so nothing is removed.
- A download is removed only when every video in it was imported and it isn't cross-seeded.
- A subtitle outside your Bazarr profile stays until one in the profile exists.
- The library pass's time left leaves out files already done.
- The healthcheck is about Courierr itself.
- The README, in plain words.

### Fixed
- Track trimming: a failure of the machine is tried again, the new copy is synced to disk before it replaces the file,
  and a file Courierr can't own is left alone.
- Sign-in: attempts are counted before Jellyfin answers, a request through a proxy or by name is never "local", and
  other sites can't frame the page.
- Saved secrets aren't sent to a new address when a connection's address changes.
- A silent Jellyfin socket is opened again.

### Removed
- The Seerr webhook stub and retired Home Assistant sensors.

## [3.0.0] - 2026-12-21

Includes 2.4.0, which was never released on its own.

### Breaking
- The feature switches in the environment are gone. Each job is now a checkbox on Courierr's page (Settings), kept in
  `/config/settings.json` and applied live. `MQTT_URL` is optional.

### Added
- Courierr's own page on port 8484, like the *arr apps: sign in with a Jellyfin administrator (Authentication
  Required), an API key and a JSON API, log files in `/config/logs`, and "update available".
- Notification connections: ntfy, Discord, Telegram, Gotify, Apprise and a webhook.
- `PUID` and `PGID`.

### Changed
- Jellyfin users are kept on Smart subtitles.
- Track trimming skips what Janitorr is about to delete, and a file that's gone meanwhile isn't a failure.

## [2.3.0] - 2026-12-21

### Added
- Tracks follow Bazarr's languages (`TRIM_TRACKS`).
- Jellyfin's subtitle language follows Bazarr (`SET_JELLYFIN_SUBTITLES`).
- Finished downloads don't pile up in Transmission (`CLEANUP_DOWNLOADS`).
- The image carries ffmpeg.

## [2.2.4] - 2026-12-17

### Fixed
- A stop right after Jellyfin drops an item no longer loses its cleanup.
- Janitorr is named only for the exact item that was leaving soon.
- *arr log folders match exactly (Far Meridian is not Far Meridian Girls).
- The Seerr poller pages by `updatedAt` (about 5 calls a quiet minute), pages issues past 20, and prunes its state.

## [2.2.3] - 2026-12-17

### Changed
- A deletion Janitorr did says so in its title: "Janitorr removed The Glass Orchard".

## [2.2.2] - 2026-12-17

### Changed
- Numbers read the way people say them: sizes drop a trailing .0 (12 GB, 4.2 GB), durations round to their natural
  unit (2 h 5 min, 3 days, 2 weeks).

## [2.2.1] - 2026-12-17

### Fixed
- `library.json` keeps the sizes and Leaving Soon marks as soon as they're read, not only when items come or go.

## [2.2.0] - 2026-12-17

### Added
- A deletion says who removed it (Janitorr, or by hand in Radarr/Sonarr) and the space freed.
- `item_deleted` events carry `by` and `freed`.

## [2.1.0] - 2026-12-17

### Changed
- `arr/notify` is exactly a Home Assistant notify action's data (`title`, `message`, `data`), poster included.
- A stop never waits for a deletion check: the check is kept in `/config` and resumed at the next start.
- Plain titles and sentences, no emoji.

## [2.0.0] - 2026-12-17

### Breaking
- `SEND_NOTIFICATIONS` is now `MQTT_SEND_READABLE_NOTIFICATIONS` and `CREATE_HOME_ASSISTANT_SENSORS` is
  `MQTT_SYNC_HA_SENSORS`. The 1.x names are gone.
- The discovery prefix, timings, Seerr webhook port and token, and `CONFIG_DIR` are internal now; any other variable
  is ignored.

## [1.2.0] - 2026-12-17

### Changed
- Settings named for what they do: `NOTIFY` → `SEND_NOTIFICATIONS`, `MQTT_DISCOVERY` → `CREATE_HOME_ASSISTANT_SENSORS`,
  `DRY_RUN` → `CLEANUP_DRY_RUN`, `SETTLE_SECONDS` → `JELLYFIN_DELETE_SETTLE_SECONDS`, `SENSORS_SECONDS` →
  `SENSORS_REFRESH_SECONDS`. The old names still work in 1.x, with a warning in the log.

## [1.1.0] - 2026-12-17

### Changed
- Jellyfin's library changes are the same events Jellyfin's Webhook plugin sends; a new show is told once.
- State lives in `/config`, and a volume there is optional.
- Messages in English throughout. The README, rewritten.

### Removed
- `TRANSMISSION_URL` and the torrents sensor (the Radarr/Sonarr queues cover any download client).
- `AVAILABLE_SHORT_MESSAGE`.

## [1.0.0] - 2026-12-17

First release: what Jellyfin's and Seerr's events mean, sent over MQTT, with no inbound connections.

- Three settings: Seerr's URL and key, and an MQTT URL. Radarr, Sonarr and Jellyfin are read from Seerr.
- Playback, failed sign-ins and subtitle failures from Jellyfin; available, leaving soon and removed from its library.
- Cleanup after a real Jellyfin deletion (off by default): Leaving Soon copies and upgrades are never deletions.
- An admin's request for someone else counts as approved.

[3.18.0]: https://github.com/mindtricksdev/courierr/compare/v3.17.0...v3.18.0
[3.17.0]: https://github.com/mindtricksdev/courierr/compare/v3.16.0...v3.17.0
[3.16.0]: https://github.com/mindtricksdev/courierr/compare/v3.15.1...v3.16.0
[3.15.1]: https://github.com/mindtricksdev/courierr/compare/v3.15.0...v3.15.1
[3.15.0]: https://github.com/mindtricksdev/courierr/compare/v3.14.0...v3.15.0
[3.14.0]: https://github.com/mindtricksdev/courierr/compare/v3.13.0...v3.14.0
[3.13.0]: https://github.com/mindtricksdev/courierr/compare/v3.12.2...v3.13.0
[3.12.2]: https://github.com/mindtricksdev/courierr/compare/v3.12.1...v3.12.2
[3.12.1]: https://github.com/mindtricksdev/courierr/compare/v3.12.0...v3.12.1
[3.12.0]: https://github.com/mindtricksdev/courierr/compare/v3.11.1...v3.12.0
[3.11.1]: https://github.com/mindtricksdev/courierr/compare/v3.11.0...v3.11.1
[3.11.0]: https://github.com/mindtricksdev/courierr/compare/v3.10.0...v3.11.0
[3.10.0]: https://github.com/mindtricksdev/courierr/compare/v3.9.1...v3.10.0
[3.9.1]: https://github.com/mindtricksdev/courierr/compare/v3.9.0...v3.9.1
[3.9.0]: https://github.com/mindtricksdev/courierr/compare/v3.8.1...v3.9.0
[3.8.1]: https://github.com/mindtricksdev/courierr/compare/v3.8.0...v3.8.1
[3.8.0]: https://github.com/mindtricksdev/courierr/compare/v3.7.0...v3.8.0
[3.7.0]: https://github.com/mindtricksdev/courierr/compare/v3.6.2...v3.7.0
[3.6.2]: https://github.com/mindtricksdev/courierr/compare/v3.6.1...v3.6.2
[3.6.1]: https://github.com/mindtricksdev/courierr/compare/v3.6.0...v3.6.1
[3.6.0]: https://github.com/mindtricksdev/courierr/compare/v3.5.0...v3.6.0
[3.5.0]: https://github.com/mindtricksdev/courierr/compare/v3.4.0...v3.5.0
[3.4.0]: https://github.com/mindtricksdev/courierr/compare/v3.3.2...v3.4.0
[3.3.2]: https://github.com/mindtricksdev/courierr/compare/v3.3.1...v3.3.2
[3.3.1]: https://github.com/mindtricksdev/courierr/compare/v3.3.0...v3.3.1
[3.3.0]: https://github.com/mindtricksdev/courierr/compare/v3.2.0...v3.3.0
[3.2.0]: https://github.com/mindtricksdev/courierr/compare/v3.1.2...v3.2.0
[3.1.2]: https://github.com/mindtricksdev/courierr/compare/v3.1.1...v3.1.2
[3.1.1]: https://github.com/mindtricksdev/courierr/compare/v3.1.0...v3.1.1
[3.1.0]: https://github.com/mindtricksdev/courierr/compare/v3.0.0...v3.1.0
[3.0.0]: https://github.com/mindtricksdev/courierr/compare/v2.3.0...v3.0.0
[2.3.0]: https://github.com/mindtricksdev/courierr/compare/v2.2.4...v2.3.0
[2.2.4]: https://github.com/mindtricksdev/courierr/compare/v2.2.3...v2.2.4
[2.2.3]: https://github.com/mindtricksdev/courierr/compare/v2.2.2...v2.2.3
[2.2.2]: https://github.com/mindtricksdev/courierr/compare/v2.2.1...v2.2.2
[2.2.1]: https://github.com/mindtricksdev/courierr/compare/v2.2.0...v2.2.1
[2.2.0]: https://github.com/mindtricksdev/courierr/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/mindtricksdev/courierr/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/mindtricksdev/courierr/compare/v1.2.0...v2.0.0
[1.2.0]: https://github.com/mindtricksdev/courierr/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/mindtricksdev/courierr/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/mindtricksdev/courierr/releases/tag/v1.0.0
