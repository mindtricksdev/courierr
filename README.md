# Courierr

**Your \*arr stack, in agreement.** Courierr is the glue for a self-hosted media server: where **Sonarr**, **Radarr**,
**Seerr** (Jellyseerr / Overseerr's successor), **Bazarr**, **Jellyfin** and **Transmission** don't talk to each other,
it carries the intent from one to the others, and tells you what happened: in **Home Assistant** over **MQTT**, as
ready-to-send phone notifications, with WhatsApp-ready text for the person who asked.

You delete a movie in Jellyfin, but Radarr still has it and Seerr still says it's *available*, so nobody can request it
again. Bazarr says Spanish and English, yet every file carries 27 subtitle languages and three foreign dubs.
Finished torrents pile up in Transmission for months because nothing removes them. And when something does happen,
you hear about it from four apps in four formats, or not at all.

## What it does

| The gap | What Courierr does |
|---|---|
| Deleted in Jellyfin, still in Radarr/Sonarr and "available" in Seerr | **Cleans up after a real deletion**: removes it from Radarr/Sonarr, clears its Seerr entry so it can be requested again. Never for a copy, an upgrade or a rename ([safety rules](#cleanup-after-a-deletion-in-jellyfin)). |
| Files full of subtitle languages and dubs nobody uses | **Tracks follow Bazarr's languages**: each file keeps the subtitles in its Bazarr profile's languages and the audio in the original language plus those; the rest is removed with a lossless remux, checked before it replaces the file ([how](#tracks-follow-bazarrs-languages)). |
| Jellyfin doesn't know which subtitles your household reads | **Jellyfin's subtitle language follows Bazarr**: every user's preferred subtitle language is set from Bazarr's default profile ([how](#jellyfins-subtitle-language-follows-bazarr)). |
| Finished torrents never leave Transmission | **Downloads don't pile up**: stopped or finished torrents already imported into the library are removed with their data; ones never imported are reported ([how](#downloads-dont-pile-up)). |
| Seerr, Jellyfin and the arrs each notify in their own way | **One stream of news**: requests, availability (with the real wait time), new episodes, Leaving Soon, playback, failed logins, as **readable notifications** (ntfy, Discord, Telegram, Gotify, Apprise, a webhook, or MQTT's `arr/notify`), **events** on `arr/event/...` and **Home Assistant sensors** with no YAML, all of it also on Courierr's own page ([what it tells](#notifications-and-home-assistant)). |

Everything shows on **its own page**, laid out like the *arr apps (Activity, Library, Downloads, Settings, System),
so you see what it did even without Home Assistant or any notifications. Each job that changes files is a checkbox
there, off until you tick it. Sign in with your **Jellyfin administrator** account: no new password.

![Courierr's Activity page in the dark theme: the library pass at 67 % with its ETA, and a history of what Courierr did (tracks trimmed, a torrent removed after import, a deletion cleaned up, a request available)](docs/activity-dark.png)

## Quick start

Add it to the Docker Compose file that already runs Seerr (same network, so it reaches the apps at the addresses
Seerr uses):

```yaml
services:
  courierr:
    image: ghcr.io/mindtricksdev/courierr:2
    container_name: courierr
    environment:
      - SEERR_URL=http://seerr:5055
      - SEERR_API_KEY=your-seerr-api-key   # Seerr > Settings > General > API Key
      - MQTT_URL=mqtt://user:password@192.168.1.10:1883   # optional: Home Assistant and arr/notify
      - BAZARR_URL=http://bazarr:6767      # optional: tracks and subtitles follow Bazarr
      - TRANSMISSION_URL=http://user:password@transmission:9091   # optional: downloads cleanup
    ports:
      - 8484:8484                          # the page
    volumes:
      - ./courierr:/config                 # settings and state
      - /path/to/media:/data               # optional: read-write, at the same path Radarr and Sonarr use
      - ./bazarr/config:/bazarr:ro         # optional: the folder with Bazarr's config.yaml (its API key)
    restart: unless-stopped
```

Then open **http://your-server:8484**, sign in with a **Jellyfin administrator** account, and tick what you want in
**Settings → Features**. Radarr, Sonarr and Jellyfin (their addresses and API keys) are read from **Seerr's own
settings**, so there's nothing else to configure. A new install sends readable notifications and publishes the Home
Assistant sensors; everything that deletes or rewrites files stays off until you tick it.

## How it fits

```mermaid
flowchart LR
  subgraph stack [Your media stack]
    J[Jellyfin]
    S[Seerr]
    RS[Radarr / Sonarr]
    BZ[Bazarr]
    T[Transmission]
  end
  C((Courierr))
  B[(MQTT broker)]
  HA[Home Assistant]
  A[Your automations]

  C -- "socket: activity log<br>API: library, users" --> J
  C -- "API: requests, issues;<br>its settings" --> S
  C -- "API: files, queues,<br>rescans, cleanup" --> RS
  C -- "API: language profiles" --> BZ
  C -- "RPC: torrents" --> T
  C -- "arr/notify, arr/event/...,<br>arr/state/..., discovery" --> B
  B --> HA
  B --> A
```

Every arrow starts at Courierr, except your browser opening its page. Plain Node 24 and ffmpeg, no npm packages, no
frontend framework, one non-root image for amd64 and arm64.

## Settings

**What Courierr does** is chosen on its page, **Settings → Features**, and kept in `/config/settings.json`. A change
applies at once, no restart:

| Feature | New install | What it does |
|---|---|---|
| Readable notifications | on | Send what happened as ready-to-read messages: on MQTT (`arr/notify`) and to every [notification connection](#notification-connections). |
| Home Assistant sensors | on | Publish the arr sensors to Home Assistant through MQTT discovery (needs `MQTT_URL`). |
| Clean up after deletions in Jellyfin | off | A real deletion in Jellyfin removes the movie or show from Radarr/Sonarr and clears its Seerr request ([safety rules](#cleanup-after-a-deletion-in-jellyfin)). |
| Rehearse that cleanup (dry run) | off | Every check runs, nothing is removed, the messages say what would have been. |
| Tracks follow Bazarr's languages | off | Files keep only the audio and subtitles in Bazarr's languages, plus the original audio ([how](#tracks-follow-bazarrs-languages)). Needs `BAZARR_URL` and the media mounted read-write. |
| Jellyfin subtitles follow Bazarr | off | Every Jellyfin user's preferred subtitle language is the first one of Bazarr's default profile ([how](#jellyfins-subtitle-language-follows-bazarr)). Needs `BAZARR_URL`. |
| Clean up finished downloads | off | Stopped or finished torrents whose videos are in the library are removed with their data; ones never imported are reported ([how](#downloads-dont-pile-up)). Needs `TRANSMISSION_URL` and the downloads mounted. |

**Where things are** is the environment, and only that:

| Variable | Default | What it is |
|---|---|---|
| `SEERR_URL` | **required** | Seerr's address, e.g. `http://seerr:5055`. |
| `SEERR_API_KEY` | **required** | Seerr > Settings > General > API Key. |
| `MQTT_URL` | none | `mqtt://user:password@host:1883` for Home Assistant and `arr/notify`. Percent-encode special characters in the password (`@` is `%40`). Plain MQTT only. Without it: no MQTT, everything else works. |
| `BAZARR_URL` | none | Bazarr's address, e.g. `http://bazarr:6767`. Its API key is read from its own `config.yaml`: mount the folder that holds it at `/bazarr`, read-only (a new key is followed). |
| `BAZARR_API_KEY` | from `/bazarr/config.yaml` | Bazarr's API key, if you'd rather not mount its config. |
| `TRANSMISSION_URL` | none | Transmission's RPC with its login: `http://user:password@transmission:9091`. While tracks are trimmed, a file Transmission still seeds is left for later. |
| `TZ` | `UTC` | Your time zone, for times in messages and logs, e.g. `Europe/London`. |
| `PUID`, `PGID` | `1000` | The user and group Courierr runs as (its files in `/config`, the files it rewrites). |
| `SEERR_PUBLIC_URL` | Seerr's Application URL | Where a message's "View" button points (`https://requests.example.com`), if Seerr's settings don't have it. |
| `JELLYFIN_PUBLIC_URL` | Jellyfin's external URL in Seerr | Where posters in messages load from (`https://jellyfin.example.com`), if Seerr's settings don't have it. |

Any other variable is ignored, the feature switches of 2.3 and earlier included.

## The page

Courierr serves its page on **port 8484**, laid out like Sonarr and Radarr (dark by default, a light theme in
Settings → General, and it works on a phone):

- **Activity**: the library pass (progress, ETA, files still seeding) and a history of what Courierr did, in sentences.
- **Library**: each movie and show that was trimmed: the languages dropped and kept, the space freed, and the files
  that couldn't be trimmed and why.
- **Downloads**: every torrent in Transmission and what Courierr decided for it: removed after import, never imported,
  left alone.
- **Settings**: General (theme, authentication, the API key, where things are), Connections (each app and whether it answers), Features (the
  checkboxes, saved with **Save Changes**), Notifications (the connections below, each with a **Test** button).
- **System**: Status (health warnings, connections, version, a newer release), Tasks (run the library pass, re-apply
  Jellyfin's subtitle language, check the downloads, read Jellyfin's library or Seerr's settings now), Logs (filterable).

![Courierr's Library page in the light theme: per movie and show, the audio and subtitle languages dropped and kept, and the space freed](docs/library-light.png)

Port **8484** keeps the *arr family's repeated digits (Sonarr 8989, Radarr 7878, Prowlarr 9696, Bazarr 6767) without
taking one of theirs.

**Signing in.** Only a **Jellyfin administrator** gets in: Courierr asks Jellyfin to check the name and password
(and closes the Jellyfin session that creates right away). The session is an HttpOnly, SameSite=Strict cookie; five
wrong passwords from one address make it wait 15 minutes. Like the *arr apps, Settings → General → **Authentication
Required** can be **Disabled for Local Addresses** (10.x, 172.16–31.x, 192.168.x, loopback, IPv6 private and
link-local). Behind Docker's port mapping every visitor may look local to Courierr, so keep it **Enabled** unless you
know what Courierr sees.

**The API.** The page uses only Courierr's own JSON API (`/api/v1`), so anything it does can be scripted with the
**API key** from Settings → General (made at the first start, kept in `/config/settings.json`, regenerated there), as
the `X-Api-Key` header like the *arr apps. A Jellyfin API key works too.

```sh
curl -H "X-Api-Key: $COURIERR_API_KEY" http://your-server:8484/api/v1/status       # health, connections, jobs
curl -H "X-Api-Key: $COURIERR_API_KEY" http://your-server:8484/api/v1/activity     # recent activity
curl -H "X-Api-Key: $COURIERR_API_KEY" -X POST -H 'Content-Type: application/json' -d '{}' \
  http://your-server:8484/api/v1/tasks/library-pass                                 # run the library pass now
```

Also `GET /api/v1/library`, `/downloads`, `/settings`, `/logs?filter=`, `/tasks`; `PUT /api/v1/settings`; and
`GET /ping` (no sign-in, for health checks). A change must be sent as JSON.

## Notification connections

Every readable message goes to each enabled connection (Settings → Notifications), and to MQTT if `MQTT_URL` is set:

| Connection | What you give it |
|---|---|
| **ntfy** | server (default ntfy.sh), topic, optional access token |
| **Discord** | a channel's webhook URL |
| **Telegram** | a bot token and a chat ID |
| **Gotify** | the server and an app token |
| **Apprise** | an [Apprise API](https://github.com/caronc/apprise-api) URL (and Apprise URLs if it has no saved config): e-mail, Slack, Pushover, Matrix and many more through one connection |
| **Webhook** | a URL that receives the message as JSON (`{ title, message, data }`, as on `arr/notify`) |
| **MQTT · Home Assistant** | `MQTT_URL`: `arr/notify`, `arr/event/...` and the sensors ([below](#notifications-and-home-assistant)) |

Secrets (tokens, webhook URLs) are kept in `/config/settings.json` and never shown again on the page.

## Keeping the apps in step

Each job reports in Courierr's status file (`docker exec courierr node src/check.mjs status`: `tracks`, `subtitles`,
`downloads`), and whatever stops one (Bazarr or Transmission not answering) shows there as a problem until it works
again.

### Tracks follow Bazarr's languages

Remove unwanted subtitle tracks and foreign audio dubs from your library, following the languages you already chose
in Bazarr. With **Tracks follow Bazarr's languages** ticked, every movie and episode file (mkv, mp4) keeps, for the language profile its movie
or show has in Bazarr:

- **Subtitles** in the profile's languages, forced and SDH ones included. Untagged subtitles only when the file has
  none in a profile language. Nothing else.
- **Audio** in the **original language** (Radarr's movie, Sonarr's show), in the profile's languages, and untagged
  audio. Other dubs go.
- **Everything else**: video, cover art, fonts (attachments), chapters, metadata.

How a file is changed, and what keeps it safe:

- **Lossless remux, never a re-encode.** `ffmpeg -c copy` writes the kept streams to a new file next to the original,
  same container, under a name Radarr, Sonarr and Jellyfin ignore.
- **Checked before it replaces anything.** `ffprobe` must show the same duration (within a second), exactly the
  streams kept, and the video stream untouched (codec, resolution, pixel format, colour, HDR and Dolby Vision side
  data). Otherwise the copy is deleted and the file is left as it was; the log says why.
- **Atomic swap.** The checked copy replaces the file in one rename, with the original's owner, group and mode. Then
  Radarr or Sonarr rescan that movie or show and Jellyfin refreshes the item.
- **Never a file without audio.** If the rule would drop every audio track, all of them stay; so does all audio when
  the original language is unknown.
- **Seeding files wait.** A file still hardlinked to a download, or one Transmission still has, is left for later:
  replacing it would only double the space.
- **No profile in Bazarr, nothing done.** A movie or show Bazarr doesn't know (yet) is looked at in a later pass.
- **Gentle on the disk.** New imports go first, then a slow pass over the whole library at start and every 6 hours:
  one file at a time, ffmpeg at the lowest CPU and disk priority. Every file looked at is remembered by path, size and
  modification time in `/config/tracks.json`, so nothing is probed twice; a changed file (an upgrade) is looked at
  again.

When the first pass over the library is done, one message says what it did: **"Trimmed 37 files, 48 GB freed"**.
There is no dry run; to see what a file would keep and drop, changing nothing:

```sh
docker exec courierr node src/check.mjs tracks "/data/movies/The Glass Orchard (2024)/The Glass Orchard (2024).mkv"
```

The media folder must be mounted **read-write at the same path Radarr and Sonarr use**. Jellyfin may see it at
another path: its item is found by folder and file name.

### Jellyfin's subtitle language follows Bazarr

With **Jellyfin subtitles follow Bazarr** ticked, every Jellyfin user's **preferred subtitle language** becomes the
first language of Bazarr's default profile (the one new movies and shows get), in the code Jellyfin itself uses
(`spa` for Spanish, the way it tags the streams it reads), and every user's **subtitle mode** is kept on **Smart**.

What Smart does (Jellyfin's own rule): when the audio that plays is **not** in the preferred subtitle language, a
subtitle in that language comes on by itself (an external one first, then one flagged default, a full one before a
forced one); when the audio **is** in that language, only a forced subtitle shows. The audio that plays is the file's
default track (Jellyfin's "Play default audio track", on by default), else the one in the user's preferred audio
language. Courierr never sets an audio preference, so the original audio stays first.

The language is applied when the profile's first language changes and to each new user (someone who picks another
language afterwards is left alone); Smart is kept for everyone. Checked every 10 minutes.

### Downloads don't pile up

Radarr and Sonarr remove a torrent only once Transmission calls it finished by its seeding rules; a torrent stopped by
hand, or one that never reached its ratio, stays forever with its data. With **Clean up finished downloads** ticked, every 10
minutes:

- A torrent that is **stopped or finished**, complete, in **Radarr's or Sonarr's download folder** (their category's
  folder in Transmission, read from their download client settings), and whose every real video (over 300 MB) is
  **hardlinked into the library** (imported) is **removed with its data**. The library keeps its own link to the file.
- A torrent complete for **2 days** whose videos were **never imported** (or only some, or its files are missing) is
  reported once, in one message for all of them, and **never removed**. Neither is a torrent outside the arrs' folders
  (added by hand): it's only ever reported.

```
2 downloads were never imported
• Harbor.Lights.S01.1080p.WEB-DL (11 GB, finished 4 months ago)
• The Glass Orchard 2160p (14 GB, finished 2 weeks ago, added by hand)
They are still in Transmission: import them in Radarr or Sonarr (Wanted → Manual Import), or remove them in Transmission.
```

Transmission's download folder must be mounted at the same path as in Transmission (usually the same `/data` mount as
the library, which is what makes hardlinks possible).

### Cleanup after a deletion in Jellyfin

With **Clean up after deletions in Jellyfin** ticked, something gone from Jellyfin is removed from the rest of the stack **only when
it really was deleted**:

- **A Leaving Soon copy is never a deletion.** A library whose name says "leaving soon" or whose folder is
  `leaving_soon` / `leaving-soon` ([Janitorr](https://github.com/Schaka/janitorr)'s) holds symlinks; when one goes,
  nothing else happens.
- **It must stay gone.** Still gone after 30 s, and Jellyfin doesn't have it again by then (an upgrade replaces the
  file: Jellyfin drops the old item and adds a new one with the same TMDB/TVDB id).
- **Radarr/Sonarr are asked after a rescan.** They rescan that one movie or show (and Courierr waits for it). Still
  has a file: **nothing removed**. A season or episode: Sonarr's episodes still having files.
- **Can't tell: nothing removed**, and the message says why: Radarr/Sonarr don't answer, the rescan failed or took more
  than 3 minutes, or its root folder is unreachable (a disk that isn't mounted must never read as "every file gone").
- **Not an upgrade:** imported, upgraded or renamed in the last 10 minutes: nothing removed.
- **Only an exact match.** Found in Radarr by TMDB id (else title and year, one match only), in Sonarr by TVDB id
  (likewise). Not sure which: nothing done.
- **Then:** a movie or show is removed from Radarr/Sonarr with its leftover files (subtitles, `.nfo`) and **no import
  exclusion**, so it can come back; a season or episode is **unmonitored** (so it isn't downloaded again); and the
  **Seerr entry is cleared** so it can be requested again. Seerr is only touched along with Radarr/Sonarr: they had it
  and don't now, or their log says they removed it in the last 24 hours (Janitorr removes from the arrs first, then
  Jellyfin drops it, so re-requesting after Janitorr works). Their log must name that very folder (`/tv/Far Meridian` is not
  `/tv/Far Meridian Girls (2010)`).
- **A stop loses nothing.** What went from Jellyfin is kept in `/config/deletions.json` before the library index
  forgets it, and a check in hand stays there until it's done: both are checked again at the next start.

Courierr never deletes media itself for this job: files are only ever removed by Radarr/Sonarr, for an item already
gone from Jellyfin, after all the checks above.

#### Try the cleanup first

**Rehearse that cleanup (dry run)** (with the cleanup ticked) runs the whole cleanup except the last step: every
check, the rescans, every decision, then **nothing removed**. The log and the message say what it **would** have done
("Radarr would remove it (dry run). Its Seerr entry would be removed (dry run)."). Watch a few deletions that way, then
untick it. To see what deleting one item would do, changing nothing:
`docker exec courierr node src/check.mjs deletion <jellyfin item id>`.

## Notifications and Home Assistant

Example messages, with made-up titles, as the phone shows them (title, then text). Numbers read the way people say
them: "850 MB", "4.2 GB", "12 GB"; "42 min", "2 h 5 min", "3 days", "2 weeks", "a year".

| When | Message on `arr/notify` | Notes | Event |
|---|---|---|---|
| A request is auto-approved in Seerr | **The Glass Orchard (2024) was requested**<br>Ana asked for this movie. It was approved automatically. | Seerr's poster, a "View" button to Seerr | `seerr/requested` |
| A request is available | **The Glass Orchard (2024) is now available**<br>Requested by Ana. It took 2 h 5 min. | Seerr's poster, "View" button; WhatsApp-ready text for the requester (`whatsapp_to`: their Seerr email, `whatsapp_message`: `"The Glass Orchard (2024)" is ready to watch`); a logbook entry. The time runs from the request to Radarr's or Sonarr's import | `seerr/available` |
| A request failed | **The request for The Glass Orchard (2024) failed**<br>Seerr couldn't hand it to Radarr. Try requesting it again, or check Radarr. | Red | `seerr/failed` |
| An issue was reported | **Ana reported an audio problem with The Glass Orchard (2024)**<br>"No sound in the last scene" | The text is the reporter's comment | `seerr/issue` |
| Something new in Jellyfin | **The Glass Orchard (2024) was added to Jellyfin**<br>*its overview*<br><br>**New episode of Harbor Lights**<br>Season 2, episode 3, "The Tide", is ready to watch. | The poster from Jellyfin, a "View on IMDB" button. A new show once, not once per season and episode | `jellyfin/item_added` |
| Janitorr put it in Leaving Soon | **Harbor Lights season 2 is leaving soon**<br>It will be deleted in about 2 weeks unless someone watches it. To keep it, tag it janitorr_keep in Sonarr. | One per movie or show season | `jellyfin/leaving_soon` |
| Someone plays something | **sam is watching Harbor Lights S02E03**<br>"The Tide" on Living Room TV (Jellyfin Android TV).<br><br>**sam resumed …** / **sam finished …** | Low importance, the poster; one notification per user (the newest replaces the last). Resumed: within 6 h of stopping the same item. A stop alone sends nothing | `jellyfin/playback_started`, `..._resumed`, `..._stopped`, `..._finished` |
| A failed login | **Failed Jellyfin sign-in as sam**<br>Someone tried to sign in as sam from 203.0.113.7 with the wrong password. If it wasn't them, check who has access. | High importance, stays until dismissed; a logbook entry | `jellyfin/authentication_failure` |
| Subtitles that failed | **Subtitles for Harbor Lights S02E03 couldn't be downloaded**<br>Jellyfin couldn't download subtitles for Harbor Lights S02E03 "The Tide" from OpenSubtitles. | | `jellyfin/subtitle_failure` |
| Something deleted in Jellyfin (cleanup on) | **The Glass Orchard was deleted**<br>Removed from Radarr. 2.1 GB freed. Its Seerr entry was removed, so it can be requested again. Ana had requested it. | Green when removed, grey when nothing was, red when it couldn't be checked (the text says why). A season or episode: "Sonarr stopped monitoring season 2, so it isn't downloaded again." | `jellyfin/item_deleted` |
| Janitorr deleted it | **Janitorr removed The Glass Orchard**<br>4.2 GB freed. Its Seerr entry was removed, so it can be requested again. Ana had requested it. | When that very item had a copy in a Leaving Soon library; otherwise "The Glass Orchard was deleted" | `jellyfin/item_deleted` |
| The first pass over the library is done (tracks) | **Trimmed 37 files, 48 GB freed**<br>Courierr looked at all 315 files in the library. 37 had audio or subtitles in languages nobody uses … | Once | |
| Downloads never imported (downloads cleanup) | **2 downloads were never imported**<br>• … (11 GB, finished 4 months ago) | Once per torrent | |

Every Seerr event also sets the **status** sensor (e.g. "The Glass Orchard (2024) was requested").

### Sending them to your phone (and WhatsApp)

Every message on `arr/notify` is **exactly the data of a Home Assistant notify action**: `title`, `message`, and
`data` with the companion app's options (`tag`, `group`, `channel`, `importance`, `color`, `notification_icon`, the
poster as `image`, `actions`). It's ready to send as a push **as it is**:

```yaml
automation:
  - alias: Courierr messages
    triggers:
      - trigger: mqtt
        topic: arr/notify
    actions:
      - action: notify.mobile_app_my_phone
        data: "{{ trigger.payload_json }}"
```

Courierr's extras ride inside `data` too, for an automation that does more than the push: `whatsapp_to` (the
requester's Seerr email or name) with `whatsapp_message`, for your WhatsApp integration to send, and `logbook`
(`{ name, message, entity_id }`). The companion app ignores them.

### MQTT topics

| Topic | Retained | Payload |
|---|---|---|
| `arr/notify` | no (QoS 1) | A message: a notify action's data, nothing else at the top level: `{ title, message, data: { tag, group, channel, color, notification_icon, importance?, persistent?, image?, actions?, whatsapp_to?, whatsapp_message?, logbook?: { name, message, entity_id? } } }` |
| `arr/event/<source>/<type>` | no (QoS 1) | What happened, as JSON (empty fields left out), with `source`, `type`, `at` |
| `arr/state/<name>` | yes | A sensor's value |
| `homeassistant/sensor/arr/<name>/config` | yes | Discovery: one device, **arr**; entities `sensor.arr_<name>` |
| `arr/status` | yes | `online`, or `offline` (last will, and on stop): the sensors show unavailable instead of stale numbers |

The Home Assistant sensors:

| Sensor | Value |
|---|---|
| `sensor.arr_shows`, `sensor.arr_movies` | Shows in Sonarr, movies in Radarr |
| `sensor.arr_sonarr_queue`, `sensor.arr_radarr_queue` | What they're downloading or waiting to import, whatever the download client |
| `sensor.arr_requests`, `sensor.arr_requests_processing` | Seerr's requests: all, and approved but not available yet |
| `sensor.arr_status` | The latest thing that happened to a request |

The events:

| Topic | Fields |
|---|---|
| `arr/event/jellyfin/playback_started`, `..._resumed`, `..._stopped`, `..._finished` | `text` ("sam stopped Harbor Lights S02E03 - The Tide at 21:00"), `user`, `item` `{ id, title, name, type, series, season, episode, year }`, `device`, `client`, `position` (stopped), `runtime`, `image` |
| `arr/event/jellyfin/item_added`, `.../leaving_soon` | `item` (with `tmdb`, `imdb`, `tvdb`) |
| `arr/event/jellyfin/item_deleted` | `item`, `outcome`: `removed`, `not_removed` (not in Radarr/Sonarr, or removing failed), `copy` (a Leaving Soon copy, or Radarr/Sonarr still have its files), `not_deleted` (Jellyfin has it again, or an import/upgrade/rename just happened), `cant_tell`, `cleanup_off`, `unmonitored` / `not_unmonitored` (seasons, episodes: with `seasons`, `episodes`), `detail`; when it went: `by` (`janitorr`, `radarr` / `sonarr`: removed there by hand, `courierr`) and `freed` (bytes) |
| `arr/event/jellyfin/authentication_failure`, `.../subtitle_failure` | `user`, `ip` / `item`, `provider` |
| `arr/event/seerr/requested`, `.../available`, `.../failed`, `.../issue` | `subject`, `media_type`, `tmdb`, `tvdb`, `message`, `image`, `url`, `requester`; available also `took` ("1 h 25 min"), `took_seconds` |

## How it gets its news

**Seerr** is polled every minute: the requests changed since the last change seen, the ones still processing, the new
issues (a quiet minute is about five calls). Each change becomes exactly the payload Seerr's webhook would have sent
(`notification_type` `MEDIA_AUTO_APPROVED` / `MEDIA_APPROVED` / `MEDIA_PENDING` / `MEDIA_AVAILABLE` /
`MEDIA_DECLINED` / `MEDIA_FAILED` / `ISSUE_CREATED`, `subject`, `message`, `image`, `media`, `request`, `issue`), so
Seerr's single webhook slot stays free for something else. `/config/seerr.json` keeps a bounded window (a request done
with: 30 days after its last change; any other: 180; at most 1000).

**Jellyfin**, with the API key Seerr has for it:

- Its **socket**, subscribed to the activity log: playback, failed logins and subtitle failures arrive within a second.
  If the socket drops, the log is read over the API meanwhile and after reconnecting, so nothing is missed.
- Its **library**, compared every 30 s (one API call, about 50 ms for 600 items). Each change becomes exactly what
  Jellyfin's [Webhook plugin](https://github.com/jellyfin/jellyfin-plugin-webhook) would send (`NotificationType`
  `ItemAdded` / `ItemDeleted`, `ItemId`, `ItemType`, `Name`, `Year`, `SeriesName`, `SeasonNumber`, `EpisodeNumber`,
  `Provider_tmdb`...). Like the plugin, a new movie or show is held until Jellyfin has its metadata (up to 5 minutes),
  and a new show's seasons and episodes are reported together, once. More than 50 items (and 30% of the library)
  appearing or vanishing at once is taken as a rescan or a disk problem: nothing reported, nothing removed.

**Radarr and Sonarr** come from Seerr's settings (the default non-4K servers), re-read every 10 minutes and whenever
one refuses its key, so a key rotated in Seerr is followed. **Bazarr**'s key comes from its own `config.yaml`, read at
every call. **Transmission** is reached with `TRANSMISSION_URL`.

## State

Courierr keeps small files in `/config`: where it is in Seerr's requests and Jellyfin's activity log, an index of
Jellyfin's library (so a deleted item can still be described, with its size and whether it was in Leaving Soon), the
deletions being checked, the last status text, the files whose tracks were looked at, the downloads already reported,
and a status file for the health check.

- **With a volume** on `/config`, nothing is missed across restarts or recreates: whatever happened while Courierr was
  down is reported when it starts again, a deletion being checked is checked again, and a remux cut short is cleaned
  up and done again.
- **Without a volume**, it works just the same, but after the container is **recreated** it starts from "now": events
  from the downtime are skipped, not replayed, and the track trimmer probes the library again.

Courierr runs as `PUID`/`PGID` (default 1000/1000, like the linuxserver.io images) and makes `/config` theirs at start;
the media must be writable by them too, for trimming tracks and cleaning up downloads. Its log is also in
`/config/logs/courierr.txt` (rotated at 1 MB, five kept), as the page's System → Logs shows it.

## Health and checks

Courierr writes `/config/status.json` every 30 s, and the image's `HEALTHCHECK` reads it: healthy when Seerr was polled
and Jellyfin's library read in the last 5 minutes, the broker is connected (or was, within 10 minutes), and no job is
stuck (Bazarr or Transmission not answering). The jobs' results are there too: files trimmed and space freed, the
pass's progress, the subtitle language set, torrents removed and never imported. The page's System → Status and
System → Logs show the same, and `docker logs courierr` everything it does, one line each.

Try it live, changing nothing and sending nothing:

```sh
docker exec courierr node src/check.mjs status                # its status file
docker exec courierr node src/check.mjs services              # where Radarr, Sonarr, Jellyfin are; do they answer
docker exec courierr node src/check.mjs deletion <jellyfin id> # what deleting that item would do (a rescan runs)
docker exec courierr node src/check.mjs seerr <request id>     # the payload the poller makes, and the message
docker exec courierr node src/check.mjs tracks <file>          # what trimming would keep and drop in that file
```

## Works with

Courierr is built around the apps a typical Jellyfin *arr stack already runs, and leaves each one its own job:

- **[Seerr](https://github.com/seerr-team/seerr)**, the successor of Jellyseerr and Overseerr: Courierr reads its
  requests and its settings (it's built and tested against Seerr).
- **[Janitorr](https://github.com/Schaka/janitorr)** deletes what nobody watches and shows it first in a Leaving Soon
  library. Courierr understands those copies (never taken for a deletion), tells you when something is leaving soon,
  and says when Janitorr removed something.
- **[Bazarr](https://www.bazarr.media)** downloads subtitles in the languages of its profiles. Courierr takes those
  profiles as the intent for the tracks a file keeps and for Jellyfin's subtitle preference.
- **[Unpackerr](https://github.com/Unpackerr/unpackerr)** (extracts archived downloads for Radarr/Sonarr) and
  **[Recyclarr](https://github.com/recyclarr/recyclarr)** (syncs quality profiles and custom formats) are good
  neighbours: they solve different problems, and Courierr doesn't replace either.
- **Download clients**: the queue sensors come from Radarr and Sonarr, so they work with any (qBittorrent,
  Transmission, Deluge, SABnzbd, NZBGet...). The download cleanup speaks **Transmission** only.

## FAQ

**Does trimming re-encode my files?** No. It's a lossless remux (`ffmpeg -c copy`): the kept audio, video and
subtitle streams are copied bit for bit into a new file, which is checked against the original before it replaces it.
What it drops is gone for good, though: tracks in languages your Bazarr profile doesn't list and that aren't the
original audio.

**Why not a Jellyfin plugin, or webhooks?** Courierr reads every app over its normal API, so no app has to reach it:
no webhook URLs to keep in sync, no plugin to update with Jellyfin (its only port is its own page). Seerr has a single webhook slot; polling
leaves it free. If Courierr was your only use of the Jellyfin Webhook plugin, you can remove it.

**Do I need Home Assistant?** No. Anything that reads MQTT can use the messages and events (Node-RED, a Discord or
Telegram bridge, your own script), and without MQTT at all, Courierr's page shows everything and the notification
connections (ntfy, Discord, Telegram, Gotify, Apprise, a webhook) send the messages.

**Is the page safe?** Only a Jellyfin administrator can sign in (Jellyfin checks the password; Courierr keeps no
account of its own), sessions are HttpOnly SameSite=Strict cookies, every change must come as JSON from the page
itself, wrong passwords are rate-limited, and no key or secret is ever shown. It's plain HTTP: keep it on your LAN, or
put it behind your reverse proxy with HTTPS.

**Will it delete my files?** Only the jobs you turn on, and only as described: Radarr/Sonarr remove what you already
deleted in Jellyfin (after the [safety rules](#cleanup-after-a-deletion-in-jellyfin)); the track trimmer replaces a
file only with its own checked, lossless copy; the download cleanup removes a torrent's data only when the library has
its own link to every video in it.

**What happens to a file that's still seeding?** It waits. Replacing a hardlinked file would leave the torrent's copy
in place and double the space; once the torrent is gone (for example by the downloads cleanup), a later pass trims it.

**I don't use Janitorr / Bazarr / Transmission.** Nothing to set: without a Leaving Soon library that part never
triggers, and the jobs that need Bazarr or Transmission stay off.

**Can I change the wording?** Untick Readable notifications and build your own messages from
`arr/event/...`, which carry every fact the messages use.

**Upgrading from 2.3?** The feature switches left the environment, with no fallback: `CLEANUP_ON_JELLYFIN_DELETE`,
`CLEANUP_DRY_RUN`, `MQTT_SEND_READABLE_NOTIFICATIONS`, `MQTT_SYNC_HA_SENSORS`, `TRIM_TRACKS`, `SET_JELLYFIN_SUBTITLES`
and `CLEANUP_DOWNLOADS` are now checkboxes (Settings → Features). Map port 8484, open the page, tick what you had. (3.0 is that release: its number says it breaks the old switches.)
`MQTT_URL` is optional now.

**Upgrading from 2.0?** `arr/notify` is now a notify action's data: `title` and `message` stay at the top, everything
else moved into `data` (`icon` is `data.notification_icon`; `whatsapp_to`, `whatsapp_message`, `logbook` are in
`data` too). `stop_grace_period` can go.

**Upgrading from 1.x?** 2.0 removed settings with no fallback: `SEND_NOTIFICATIONS` (or `NOTIFY`) is
`MQTT_SEND_READABLE_NOTIFICATIONS`, `CREATE_HOME_ASSISTANT_SENSORS` (or `MQTT_DISCOVERY`) is `MQTT_SYNC_HA_SENSORS`,
`DRY_RUN` is `CLEANUP_DRY_RUN`; the timings, `SEERR_WEBHOOK_PORT`/`TOKEN` and `CONFIG_DIR` are fixed values (ignored if
still set). From 1.0, mount your state at `/config` instead of `/data`.

## Development

```sh
node --test      # fake Seerr, Radarr, Sonarr, Jellyfin (with a real websocket and sign-in), Bazarr, Transmission, an MQTT broker
```

A version tag (`git tag v1.2.3 && git push --tags`) builds the image for amd64 and arm64 and pushes it to
`ghcr.io/mindtricksdev/courierr` (`1.2.3`, `1.2`, `1`, `latest`).

## License

MIT
