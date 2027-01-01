<p align="center"><img src="docs/logo.svg" width="96" height="96" alt="Courierr logo: two slate chain links joined by a teal core"></p>
<p align="center">
<a href="https://github.com/mindtricksdev/courierr/actions/workflows/ci.yml"><img src="https://github.com/mindtricksdev/courierr/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
<a href="https://github.com/mindtricksdev/courierr/releases/latest"><img src="https://img.shields.io/github/v/release/mindtricksdev/courierr" alt="Latest release"></a>
<a href="https://github.com/mindtricksdev/courierr/pkgs/container/courierr"><img src="https://img.shields.io/badge/image-ghcr.io-blue" alt="Image on ghcr.io"></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/mindtricksdev/courierr" alt="MIT license"></a>
</p>

# Courierr

**Your \*arr stack, in agreement.**

Sonarr, Radarr, Seerr, Bazarr, Jellyfin and your torrent client are great apps. But they don't really talk to each
other. Courierr is the small helper that sits between them. It carries what one app wants over to the others, and it
tells you what happened.

## The problems it fixes

You've probably seen some of these:

- **You delete a movie in Jellyfin, but it isn't really gone.** Radarr still has it, and Seerr still says it's
  available. Nobody can request it again.
- **Your files are full of languages nobody uses.** Bazarr says Spanish and English. Yet every file has 27 subtitle
  tracks and three dubbed audio tracks.
- **Jellyfin doesn't show the right subtitles.** It doesn't know which language your family reads.
- **Finished downloads pile up.** Radarr and Sonarr only remove a torrent when the client says it's done seeding. A
  torrent you paused stays forever, with all its data.
- **You never quite know what happened.** Each app notifies in its own way, or not at all.

## What Courierr does about them

| The problem | What Courierr does |
|---|---|
| Deleted in Jellyfin, still in Radarr, Sonarr and Seerr | Removes it from Radarr or Sonarr and clears the Seerr request, so it can be requested again. Only after careful checks: never for a copy, an upgrade or a rename. |
| Too many subtitle and audio tracks | Removes the languages you don't use: subtitles stay in your Bazarr languages, audio in the original language plus those. A lossless copy (no re-encoding), checked before it replaces the file. |
| Jellyfin shows the wrong subtitles | Sets every Jellyfin user's subtitle language to Bazarr's first language, in Smart mode: subtitles come on when the audio is in another language. |
| Finished downloads pile up | Removes stopped or finished torrents once every video in them is in your library, or your library has it in the same or better quality. Tells you about the others that were never imported, and why. |
| You don't know what happened | Tells you in plain words: on its own page, as phone notifications (ntfy, Discord, Telegram, Gotify, Apprise, a webhook), and in Home Assistant over MQTT. |

Each job that changes files is a checkbox, and it's off until you tick it.

![Courierr's Activity page in the dark theme: the library run at 67 % with its time left, and a list of what Courierr did, like unused languages removed from an episode, a torrent removed after import, and a deletion cleaned up](docs/activity-dark.png)

## Start in two minutes

Add this to the Docker Compose file that already runs Seerr, next to it (same network). Change the three paths on the
left to your own: they're the folders Seerr, Bazarr and your media already use.

```yaml
services:
  courierr:
    image: ghcr.io/mindtricksdev/courierr:latest
    container_name: courierr
    environment:
      - TZ=Europe/Madrid
    ports:
      - 8484:8484
    volumes:
      - ./courierr:/config
      - ./seerr/config:/seerr:ro       # Seerr's config folder: its API key, no typing
      - ./bazarr/config:/bazarr:ro     # Bazarr's config folder (config.yaml): its API key, no typing
      - ./radarr/config:/radarr:ro     # Radarr's config folder (radarr.db): your download client and its login
      - ./janitorr:/janitorr:ro        # Janitorr's folder: its log and settings, what it removed and when it will
      - /path/to/media:/data           # your library and downloads, at the same path Radarr and Sonarr use
    restart: unless-stopped
```

Then run `docker compose up -d courierr` and open **http://your-server:8484**:

1. Sign in with your **Jellyfin administrator** account. There's no account to make.
2. Tick what you want in **Settings → Features**.
3. Only if you use an MQTT broker with a password: type it in **Settings → Connections**.

That's it. Courierr finds Seerr and Bazarr on your network by itself. Radarr, Sonarr and Jellyfin (every Radarr and
Sonarr, 4K ones too) and their API keys come from Seerr's own settings, and the download client and its login from
Radarr's.

**Without Seerr's folder mounted**, or if Seerr has an unusual container name, the page asks for a **setup token**
first. It's in `docker logs courierr`, so only someone who runs the container can set it up. Then you confirm what was
found and type what's missing:

![The first start's setup: Seerr, Bazarr, qBittorrent and an MQTT broker found on the network, only Seerr's API key and qBittorrent's login asked for, and a Looks good button](docs/setup-dark.png)

The other mounts are optional too: without `/bazarr` you type Bazarr's API key, without `/radarr` the download client's
password, and without `/data` the jobs that change files can't run. Without `/janitorr` the messages can't say in how
long something leaves, only "is leaving soon", and a show without season folders that Janitorr removed only "was
deleted". No Radarr? Mount Sonarr's folder at `/sonarr`.

## How it fits

```mermaid
flowchart LR
  subgraph stack [Your media stack]
    J[Jellyfin]
    S[Seerr]
    RS[Radarr / Sonarr]
    BZ[Bazarr]
    T[Transmission / qBittorrent]
  end
  C((Courierr))
  B[(MQTT broker)]
  HA[Home Assistant]
  P[Your phone]

  C -- "library, users,<br>activity" --> J
  C -- "requests, issues,<br>its settings" --> S
  C -- "files, queues,<br>rescans, cleanup" --> RS
  C -- "language profiles" --> BZ
  C -- "torrents" --> T
  C -- "messages, sensors" --> B
  B --> HA
  C -- "ntfy, Discord,<br>Telegram, …" --> P
```

Courierr only ever calls the apps. None of them needs to call Courierr. It's plain Node and ffmpeg, with no npm
packages and no frontend framework, in one small image for amd64 and arm64.

## Settings

**What Courierr does** is set on its page, in **Settings → Features**. Changes apply right away. No restart.

| Feature | New install | What it does |
|---|---|---|
| Readable notifications | on | Sends what happened as short messages to your notification connections, and to MQTT. |
| Home Assistant sensors | on | Adds an **arr** device to Home Assistant (needs MQTT). |
| Clean up after deletions in Jellyfin | off | Removes a deleted movie or show from Radarr or Sonarr, and clears its Seerr request. |
| Rehearse that cleanup (dry run) | off | Does every check, removes nothing, and says what it would have done. |
| Remove unused languages | off | Removes subtitles and audio in languages you don't use (needs Bazarr and your media). |
| Jellyfin subtitles follow Bazarr | off | Sets everyone's subtitle language in Jellyfin, in Smart mode (needs Bazarr). |
| Clean up finished downloads | off | Removes imported torrents, and ones you have in the same or better quality, from your download client (needs the client and your downloads). |

**Where things are** is set on the page too, in **Settings → Connections** (Seerr, Bazarr, your download client,
MQTT) and **Settings → General** (the links in messages). Changes apply right away.

**The environment** can set any of them instead, the way the \*arr apps take `SONARR__AUTH__APIKEY`. That's handy for
automation, or to keep a password with your other secrets. A value set there wins, and the page shows it locked.
Names are `COURIERR__SECTION__KEY`:

| Variable | What it is |
|---|---|
| `COURIERR__SEERR__URL` | Seerr's address, like `http://seerr:5055`. |
| `COURIERR__SEERR__APIKEY` | Seerr → Settings → General → API Key. Not needed with Seerr's config folder mounted at `/seerr` (read-only): its key is read from its `settings.json` each time. |
| `COURIERR__BAZARR__URL` | Bazarr's address, like `http://bazarr:6767`. |
| `COURIERR__BAZARR__APIKEY` | Bazarr's API key. Not needed if Bazarr's config folder is mounted at `/bazarr`: the key is read from its `config.yaml`. |
| `COURIERR__DOWNLOADCLIENT__URL` | Your download client: `transmission://user:password@transmission:9091` or `qbittorrent://user:password@qbittorrent:8080`. Not needed with Radarr's config folder mounted at `/radarr` (read-only). |
| `COURIERR__MQTT__URL` | Your broker, for Home Assistant: `mqtt://user:password@192.168.1.10:1883`. |
| `COURIERR__GENERAL__SEERRPUBLICURL` | Where a message's "View" button points, if Seerr doesn't know its own public address. |
| `COURIERR__GENERAL__JELLYFINPUBLICURL` | Where posters in messages come from and the WhatsApp text's link points, if Seerr doesn't know Jellyfin's public address. |

Write `@` in a password as `%40`. And for the container itself:

| Variable | What it is |
|---|---|
| `TZ` | Your time zone, like `Europe/Madrid`. Times in messages and logs use it. |
| `PUID`, `PGID` | The user and group Courierr runs as (default 1000). A file it rewrites keeps its owner and group; that only works for files this user owns, so others are left alone ([see below](#file-owners)). |
| `UMASK` | The permissions of the files Courierr makes (default `022`), like the linuxserver.io images. |

A saved key or password only goes to the address it was saved for. Change the address, and type it again.

**Download clients.** Transmission and qBittorrent work today. Deluge, SABnzbd and NZBGet don't yet. The address and the
login come from Radarr's or Sonarr's own settings: from their database, only read, when their config folder is mounted at
`/radarr` or `/sonarr`. Without it, only the password is left to type: their API hides it.

## The page

Courierr's page lives on **port 8484**. Like Sonarr (8989), Radarr (7878) and Bazarr (6767), the number repeats its
digits, and no other \*arr app uses it. It looks and works like the \*arr apps: a sidebar, a toolbar, a dark theme
(and a light one), and it works on a phone.

- **Activity**: what Courierr is doing now, and what it did lately, in plain sentences.
- **Library**: every movie and show it cleaned up, the languages it removed and kept, the space it saved, and the
  Radarr or Sonarr it belongs to when you have more than one.
- **Downloads**: every torrent in your client, and what Courierr decided about it.
- **Settings**: General (theme, sign-in, API key), Connections (your apps and download client), Features (the
  checkboxes), Notifications (where messages go, each with a **Test** button).
- **System**: Status (each app's health, each Radarr and Sonarr on its own row, versions, a newer release), Tasks (run a
  job now), Logs.

![Courierr's Library page in the light theme: for each movie and show, the audio and subtitle languages removed and kept, and the space saved](docs/library-light.png)

<details>
<summary>More screenshots: Downloads, System → Status</summary>

![Courierr's Downloads page in the dark theme: each torrent, its size and state, and what Courierr decided, with the Radarr it belongs to](docs/downloads-dark.png)

![System → Status in the dark theme: each app's connection on its own row, Radarr and Radarr 4K included, and Courierr's version](docs/status-dark.png)

</details>

**Signing in.** Only a Jellyfin administrator can sign in. Jellyfin checks the password, so Courierr keeps no accounts
of its own. Five passwords that Jellyfin refuses make that address wait 15 minutes (behind a reverse proxy, that's
everyone who isn't signed in yet).

**The first start.** Courierr looks for the apps on their usual container names (`seerr`, `jellyseerr`, `overseerr`,
`bazarr`, `transmission`, `qbittorrent`, `mosquitto`, `mqtt`, `emqx`), and only where a name points to a private address.
With Seerr's config folder mounted, it uses the key in it and connects by itself; the same goes for Bazarr, and for
the download client with Radarr's. An app that starts later is picked up within half a minute.

Without that folder it sends no key or password to anything it found. Nobody can sign in yet (Jellyfin is found through
Seerr), so the page offers the setup with the token instead. It closes for good once Seerr answers with a Jellyfin
server. The token is only in the container's log, not in the one on the page.

**Seerr moved to another address** and nobody can sign in any more? Set `COURIERR__SEERR__URL` in the environment (and
`COURIERR__SEERR__APIKEY`, if Seerr's folder isn't mounted) and restart Courierr.

Like the \*arr apps, Settings → General → **Authentication Required** can be set to **Disabled for Local Addresses**.
Be careful with it:

- Behind Docker's port mapping, everyone may look local to Courierr.
- A request through a reverse proxy (it sends `X-Forwarded-For`) never counts as local.
- Neither does one by a public name, like `courierr.example.com` (that's how a "DNS rebinding" web page would try it). An
  address, a bare name (`http://nas:8484`) and local endings like `nas.local` or `nas.lan` are fine. So there's no list
  of allowed hosts to fill in.
- A visitor let in that way sees everything but the API key, and can change what the jobs do. To change the
  connections, the notifications or who may sign in, they have to sign in (the button at the top right).

Leave it on **Enabled** unless you're sure.

**In a dashboard.** Organizr, Homarr and the like can show Courierr in a frame when they run on the same host. For one
on another host, add its address in Settings → General → **Allowed to embed**. Any other site is refused.

Signing in inside a frame works when the dashboard and Courierr share a host or a domain (`dash.example.com` and
`courierr.example.com`). Otherwise the browser doesn't keep the sign-in, on purpose: open Courierr in its own tab.

**The API.** The page only uses Courierr's own API, so you can script anything it does. Use the **API key** from
Settings → General in the `X-Api-Key` header, just like with the \*arr apps:

```sh
curl -H "X-Api-Key: $COURIERR_API_KEY" http://your-server:8484/api/v1/status
curl -H "X-Api-Key: $COURIERR_API_KEY" http://your-server:8484/api/v1/activity
curl -H "X-Api-Key: $COURIERR_API_KEY" -X POST -H 'Content-Type: application/json' -d '{}' \
  http://your-server:8484/api/v1/tasks/library-pass
```

There's also `GET /api/v1/library`, `/downloads`, `/settings`, `/logs`, `/tasks`, `PUT /api/v1/settings`,
`POST /api/v1/connections/test`, and `GET /ping` (no sign-in needed, for health checks).

## Where messages go

Add as many as you like in **Settings → Notifications**:

| Connection | What it needs |
|---|---|
| **ntfy** | a topic (and a server, if not ntfy.sh) |
| **Discord** | a channel's webhook URL |
| **Telegram** | a bot token and a chat ID |
| **Gotify** | the server and an app token |
| **Apprise** | an [Apprise API](https://github.com/caronc/apprise-api) URL. Through it: email, Slack, Pushover, Matrix and many more |
| **Webhook** | any URL. It gets the message as JSON |
| **MQTT and Home Assistant** | Settings → Connections → MQTT ([details below](#home-assistant-and-mqtt)) |

Everything also shows on the page, so you see it even with no notifications at all. When a service can't be reached or
asks to slow down, the message is sent again for up to an hour, in order. (Not when it was reached and something went
wrong after: it may have the message already.)

## How each job works

### Remove unused languages

Bazarr already knows which subtitle languages you want. Courierr uses that. For each movie and episode (mkv and mp4),
using the language profile that title has in Bazarr, it keeps:

- **Subtitles** in your profile's languages, including forced and SDH ones. Until the file has a subtitle in one of
  your languages (inside it, or a file Bazarr put next to it), **every** subtitle stays. Subtitles with no language
  tag stay too, while there's nothing in your languages inside the file.
- **Audio** in the original language (from Radarr or Sonarr), in your profile's languages, and audio with no language
  tag. Other dubs go.
- **Everything else**: the video, fonts, chapters. (An `.mkv` with a cover image in it is left as it is: a copy would
  make the cover a second video track.)

It also repairs a common fault: an `.mkv` with no audio track marked as the default one. Without that mark Jellyfin may
send a browser Dolby or DTS sound it can't play, and there's no sound. Courierr marks the original audio, in a copy made
and checked the same way. With nothing to remove, AAC sound (it plays everywhere) and files with a cover are left alone.

So a Spanish household with a Korean film keeps the Korean audio, the Spanish and English subtitles, and loses the
rest.

How it stays safe:

- **No re-encoding.** It copies the tracks it keeps, bit for bit (`ffmpeg -c copy`), into a new file next to the old
  one.
- **It checks before it replaces.** Same length, exactly the tracks it meant to keep, and the video untouched
  (resolution, colours, HDR and Dolby Vision included). A file is as long as its longest track: when that was a dub it
  removed, the copy must be as long as the kept tracks really are in the original (read from the end of the file).
  If anything is off, the copy is deleted and your file stays as it was.
- **A clean swap.** The new file takes the old one's place in one step, with the same owner and permissions. Then
  Radarr or Sonarr rescan it and Jellyfin refreshes it.
- **Never a file without its original audio.** If no track is in the original language, or that language is unknown, it
  keeps all the audio.
- **Files being watched wait.** A file someone is playing (or has paused) in Jellyfin isn't replaced until a later run.
- **Seeding files wait.** A file your torrent client is still seeding is left alone for now.
- **Leaving soon? Left alone.** A file [Janitorr](https://github.com/Schaka/janitorr) is about to delete isn't worth
  the work.
- **Gentle on your disks.** One file at a time, at the lowest CPU and disk priority. New imports go first. The whole
  library is checked at start and every 6 hours, and each file is only looked at once (until it changes). One that kept
  foreign subtitles for want of yours is looked at again when Bazarr's file arrives next to it.
- **Every Radarr and Sonarr.** A 4K instance's files too: the original language comes from the instance that has the
  file, and Bazarr's profile from the same movie or show (Bazarr follows one Radarr and one Sonarr, so another
  instance's title is matched by its IMDb or TVDB id).

When the first run over your library is done, you get one message, like **"Library cleaned up: 48 GB freed"**. To see
what a file would keep and lose, without changing it:

```sh
docker exec courierr node src/check.mjs tracks "/data/movies/The Glass Orchard (2024)/The Glass Orchard (2024).mkv"
```

Your media has to be mounted **read-write, at the same path Radarr and Sonarr use**.

### Jellyfin's subtitles follow Bazarr

Courierr sets every Jellyfin user's subtitle language to the first language in Bazarr's default profile. It uses the
code Jellyfin itself uses (`spa` for Spanish). It also keeps everyone on Jellyfin's **Smart** subtitle mode.

Here's what Smart does, straight from Jellyfin's code:

- **The audio is in another language** (say, an English film for a Spanish viewer): Spanish subtitles come on by
  themselves.
- **The audio is in your language**: only forced subtitles show, like signs or a few lines in another language.

Which audio plays? The file's default track, unless the user turned off "Play default audio track". Courierr never
sets an audio preference, so the original audio stays first.

Jellyfin also has **Remember subtitle selections**, on for everyone unless turned off. It remembers which track number was
playing on each title, not the language, so it picks the wrong subtitles once a file gets better ones or loses some.
Courierr turns it off for every user: each title starts with the right subtitles. You can still pick others while you
watch; they're just not remembered for the next time. (Jellyfin's **Remember audio selections** stays as each user has it.
It decides which audio plays, and so whether subtitles are needed.)

If someone later picks another subtitle language for themselves, Courierr leaves it. It only sets the language again
when Bazarr's first language changes, or for a new user. It checks every 10 minutes.

### Downloads don't pile up

Every 10 minutes, Courierr looks at your download client's torrents:

- A torrent is **removed with its data** when it's stopped or finished, complete, in Radarr's or Sonarr's download
  folder, and every video in it (samples, trailers and extras aside) is already in your library. Your library keeps
  its own copy (a hardlink), so nothing you watch goes. An extra is one in a folder of them, or a video named as one
  and much smaller than the main one: a full-size "The Interview" is a movie. A torrent that shares a file with another
  torrent (a cross-seed) is never removed, nor one whose own file is your library's (imported where it lies).
- For a torrent that finished **2 days ago but was never imported**, Courierr asks Radarr or Sonarr why:
  - **You already have it, in the same or better quality** (a 720p that came out before the 1080p): it's removed too,
    once it's stopped, without a message (it's in Activity). Radarr or Sonarr is asked again right before that, and your
    library's copy has to be on the disk.
  - **Anything else** gets one message with the reason, and is never removed.
- Anything you added by hand outside Radarr's and Sonarr's folders is never removed.

```
2 downloads were never imported
• Harbor Lights season 1 (11 GB): Sonarr couldn't match its files to episodes
• Home.Movies.2009.DVD (4.4 GB): added by hand, finished 2 weeks ago
Import them in Radarr or Sonarr, or remove them from qBittorrent.
```

Every Radarr and Sonarr counts: a torrent in any instance's download folder is theirs, and it's imported when it's in
any instance's library. If one of them doesn't answer, nothing is reported that round (its torrents would look added
by hand), but a torrent whose every video is in a library is still removed.

Mount your downloads at the same path your client uses (usually the same `/data` as your library: that's also what
makes hardlinks work).

### Cleanup after a deletion in Jellyfin

When you delete something in Jellyfin, Courierr removes it from the rest of your stack **only when it's really gone**:

- **A Leaving Soon copy isn't a deletion.** Janitorr's Leaving Soon libraries hold links. When one goes, nothing
  happens.
- **It has to stay gone** for 30 seconds. An upgrade swaps the file, and Jellyfin briefly drops the old item.
- **Radarr or Sonarr check first.** They rescan that movie or show. If they still have a file, nothing is removed.
- **Only when the file went missing from the disk.** Radarr's or Sonarr's own history has to say so, or it was Janitorr:
  its log says so, or the file was leaving soon and they no longer want it. If you deleted a bad file in Radarr or
  Sonarr to get a better one, or a new one is already on its way, nothing is removed.
- **When in doubt, nothing happens.** If an app doesn't answer, a rescan fails, or a disk isn't mounted, nothing is
  removed, and the message says why. After a restart of the whole server, an app that's still starting gets 10 minutes.
- **Not right after an import.** Imported, upgraded or renamed in the last 10 minutes? Nothing is removed.
- **It looks twice.** Right before each removal, Courierr asks all of this once more: something can come back while it
  waits its turn.
- **Only an exact match.** A movie is matched by its TMDB id, a show by its TVDB id. Only when Jellyfin has no id for
  it, by title and year, and only if exactly one matches.
- **Every Radarr and Sonarr.** The movie or show is looked for in each one Seerr knows (4K too). It's removed from
  each that no longer has a file, and stays in each that still has one; the Seerr request is cleared only when none
  still has it. If one of them doesn't answer, nothing is removed anywhere.
- **Never many at once.** After 5 removals within an hour (counted across every Radarr and Sonarr, and across a
  restart), the rest are held, not removed. You get one message, and each one waits in **Activity** with a
  **Confirm** button (it's checked again from the start before anything is removed). Removals are also spaced a few
  seconds apart. And if a root folder looks empty to Courierr (a disk that isn't mounted), nothing is removed.
- **Then:** the movie or show is removed from Radarr or Sonarr (with no import exclusion, so it can come back), a
  season or episode is unmonitored, and the Seerr request is cleared so it can be requested again. In a season that's
  still airing only the episodes you deleted are unmonitored: the next ones still come. A show left with no
  episode in Jellyfin stays in Sonarr while it waits for others or downloads them.
- **A restart loses nothing.** A deletion being checked is kept in `/config` and checked again at the next start.

Courierr never deletes media itself for this. Radarr and Sonarr do, for something you already deleted in Jellyfin.

**Try it first:** tick **Rehearse that cleanup (dry run)**. Everything is checked, nothing is removed, and the
messages say what would have happened ("Dry run: would be removed from Radarr, and its request cleared"). Untick it
when you trust it.

## Home Assistant and MQTT

With a broker set up, every message also goes to `arr/notify`, ready to send to your phone as it is:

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

Each message is exactly the data of a Home Assistant notify action: a title, a message, and the companion app's
options (poster, buttons, colour). A few extras ride along, which the companion app ignores: `logbook`, and for a
request that became available, each new episode of a requested show, and what's leaving soon, `whatsapp_to` (the
requester's Seerr email or name) and `whatsapp_message`, which ends with a link to the episode, season or movie in
Jellyfin. They're there if you
want to build more yourself, for example an automation that messages the person who asked through a WhatsApp
integration.

Some examples (made-up titles):

| When | Message on `arr/notify` | Notes | Event |
|---|---|---|---|
| A request is auto-approved in Seerr | **The Glass Orchard (2024) was requested**<br>Requested by Ana, approved automatically. | Seerr's poster, a "View" button to Seerr. On the phone, "is now available" or "failed" takes its place | `seerr/requested` |
| A requested season is there | **Harbor Lights season 2 is now available**<br>Requested by Ana. It took 2 hours 5 minutes. 3 episodes so far.<br><br>Requested before it was released:<br>Requested by Ana 5 months before release. Ready 15 hours after it came out. | Once, when every episode released so far can be watched (or after 6 hours with nothing new, with how many are missing). Seerr's own "available", which comes only with the last episode, isn't sent on top. WhatsApp-ready text for the requester: `Harbor Lights season 2 is ready to watch (3 episodes so far)`, and when they requested it before it was released: `Released 15 hours ago. You requested it 5 months ago.` | `seerr/available`, when the season is complete |
| A new episode of it | **New episode of Harbor Lights**<br>S2E4 "Salt Marsh" is ready to watch. Released 2 hours ago. | One that arrives early: "Will be released in 2 hours." One message for several that arrive together. WhatsApp-ready text for the requester: the same sentence | `jellyfin/item_added` |
| A requested movie is there | **The Glass Orchard (2024) is now available**<br>Requested by Ana. It took 2 hours 5 minutes.<br>*its overview*<br><br>Requested before its digital or disc release:<br>Requested by Ana 5 weeks before its home release. Ready 1 day early. | Once, as it arrives in Jellyfin (Seerr's own "available", minutes later, isn't sent on top; it's the message when Courierr didn't see it arrive). The poster, "View" and "View on IMDB" buttons; WhatsApp-ready text for the requester (`whatsapp_to`: their Seerr email, `whatsapp_message`: `"The Glass Orchard (2024)" is ready to watch`, and when they requested it before that release: `Its home release was 2 days ago. You requested it 5 weeks ago.`) | `jellyfin/item_added`, `seerr/available` |
| A request failed | **The request for The Glass Orchard (2024) failed**<br>Radarr didn't take it. Request it again, or check Radarr. | Red | `seerr/failed` |
| An issue was reported | **Ana reported an audio problem with The Glass Orchard (2024)**<br>"No sound in the last scene" | The text is the reporter's comment | `seerr/issue` |
| Something new in Jellyfin | **The Glass Orchard (2024) was added to Jellyfin**<br>*its overview*<br><br>**New episode of Harbor Lights**<br>S2E3 "The Tide" is ready to watch. Released 2 days ago. | The poster from Jellyfin, a "View on IMDB" button. A new show once, not once per season and episode | `jellyfin/item_added` |
| Janitorr put it in Leaving Soon | **Harbor Lights season 2 is leaving in 2 weeks**<br>It stays if someone watches it. Requested 4 months ago by Ana, who gets a WhatsApp reminder. | The 2 weeks are Janitorr's own `leaving-soon`, read from its `application.yml` (`/janitorr` mounted). "Within 2 weeks" when it can go sooner: the disk just filled past one of Janitorr's free space levels, its settings changed lately, Janitorr or Courierr was off for a while, or something has a tag Janitorr goes by. "Is leaving soon" when there's no telling: its settings aren't there, `leaving-soon-threshold-offset-percent` is set, or it's there for a tag and the disk isn't full enough yet. While Janitorr only rehearses (`dry-run`), nothing is said. Once per movie or show season, between 10:00 and 21:00; what comes together is one message. WhatsApp-ready text for whoever requested it, unless they've watched it all (then: "Requested 4 months ago by Ana, who watched it 3 months ago."); sending it takes your own automation (`whatsapp_to`, above): "Harbor Lights season 2 will be removed in about 2 weeks because nobody has watched it lately. You requested it 4 months ago. You're on episode 4 of 10. Play it before then to keep it, or request it again later." Janitorr does this for shows only when Sonarr keeps them in season folders | `jellyfin/leaving_soon` |
| Someone plays something | **sam is watching Harbor Lights S02E03**<br>"The Tide" on Living Room TV.<br><br>**sam resumed …** / **sam finished …** | Low importance, the poster; one notification per user (the newest replaces the last). A TV that only gives its model number is named by its brand ("Philips TV"); the name you give it in Jellyfin → Dashboard → Devices wins. Resumed: within 6 hours of stopping the same item. A stop alone sends nothing | `jellyfin/playback_started`, `..._resumed`, `..._stopped`, `..._finished` |
| A failed login | **Failed Jellyfin sign-in as sam**<br>Wrong password from 203.0.113.7. If it wasn't sam, check who has access. | High importance, stays until dismissed; a logbook entry | `jellyfin/authentication_failure` |
| Subtitles that failed | **Subtitles for Harbor Lights S02E03 couldn't be downloaded**<br>OpenSubtitles didn't have them, or didn't answer. | | `jellyfin/subtitle_failure` |
| Something deleted in Jellyfin (cleanup on) | **The Glass Orchard was deleted**<br>Removed from Radarr, 2.1 GB freed. Ana can request it again. | Green when removed, grey when nothing was, red when it couldn't be checked (the text says why). Already gone from Radarr: just "You can request it again." A season or episode: "Sonarr won't download it again, 1 GB freed." | `jellyfin/item_deleted` |
| Janitorr deleted it | **Janitorr removed The Glass Orchard**<br>Nobody watched it lately. 4.2 GB freed. Ana can request it again. | When Janitorr's log says so (`/janitorr` mounted) or that very item had a copy in a Leaving Soon library; otherwise "The Glass Orchard was deleted" | `jellyfin/item_deleted` |
| Many deletions at once | **Did you delete all of these?**<br>Courierr removed the first 5 and is holding 8 more. Confirm or keep them in Activity. | Red, high importance, once per burst | `jellyfin/item_deleted` (`held`) |
| The first run over the library is done (unused languages) | **Library cleaned up: 48 GB freed**<br>Removed unused languages from 37 files. 1 file was skipped: The Quiet Harbor (2021). | Once. Several skipped: "3 files were skipped, see Library." | |
| A download never imported (downloads cleanup) | **Paper Lanterns season 1 was never imported**<br>Sonarr couldn't match its files to episodes. Import it by hand in Sonarr, or remove it from qBittorrent. | Once per torrent; several at once in one message. None for one your library has in the same or better quality: it's removed | |

Every Seerr event also sets the **status** sensor (e.g. "The Glass Orchard (2024) was requested").

Courierr also adds an **arr** device to Home Assistant, with no YAML:

| Sensor | Value |
|---|---|
| `sensor.arr_shows`, `sensor.arr_movies` | Shows in Sonarr, movies in Radarr |
| `sensor.arr_sonarr_queue`, `sensor.arr_radarr_queue` | What they're downloading or waiting to import |
| `sensor.arr_requests`, `sensor.arr_requests_processing` | Seerr's requests: all of them, and approved but not ready yet |
| `sensor.arr_status` | The latest thing that happened to a request |

<details>
<summary>All MQTT topics and events</summary>

| Topic | Retained | Payload |
|---|---|---|
| `arr/notify` | no (QoS 1) | A message: `{ title, message, data: { tag, group, channel, color, notification_icon, importance?, priority?, persistent?, image?, actions?, whatsapp_to?, whatsapp_message?, logbook? } }` |
| `arr/event/<source>/<type>` | no (QoS 1) | What happened, as JSON, with `source`, `type`, `at` |
| `arr/state/<name>` | yes | A sensor's value |
| `homeassistant/sensor/arr/<name>/config` | yes | Discovery: one device, **arr** |
| `arr/status` | yes | `online`, or `offline` (so the sensors show unavailable instead of old numbers) |

| Event | Fields |
|---|---|
| `arr/event/jellyfin/playback_started`, `..._resumed`, `..._stopped`, `..._finished` | `text`, `user`, `item` `{ id, title, name, type, series, season, episode, year }`, `device`, `client`, `position` (stopped), `runtime`, `image` |
| `arr/event/jellyfin/item_added`, `.../leaving_soon` | `item` (with `tmdb`, `imdb`, `tvdb`) |
| `arr/event/jellyfin/item_deleted` | `item`, `outcome` (`removed`, `not_removed`, `copy`, `not_deleted`, `cant_tell`, `cleanup_off`, `unmonitored`, `not_unmonitored`), `detail`, `by` (`janitorr`, `radarr`, `sonarr`, `courierr`), `freed` (bytes) |
| `arr/event/jellyfin/authentication_failure`, `.../subtitle_failure` | `user`, `ip` / `item`, `provider` |
| `arr/event/seerr/requested`, `.../available`, `.../failed`, `.../issue` | `subject`, `media_type`, `tmdb`, `tvdb`, `message`, `image`, `url`, `requester`; available also `took`, `took_seconds` |

</details>

## How it gets its news

- **Seerr** is checked every minute: new and changed requests, and new issues. Seerr's own webhook slot stays free for
  something else.
- **Jellyfin**: its live connection brings playback, failed logins and subtitle failures within a second. Its library
  is compared every 30 seconds, so Courierr sees what was added or deleted. If a lot appears or vanishes at once (a
  rescan, a disk problem), Courierr stays quiet and removes nothing.
- **Radarr and Sonarr** come from Seerr's settings, read again every 10 minutes. A key you change in Seerr is
  followed.
- **Bazarr's** key is read from its `config.yaml` each time, so a new key is followed too.

## File owners

Courierr replaces a file it cleaned up with one that has the same owner, group and permissions. Running as `PUID` and
`PGID`, it can only do that for files of that user and group. So run it as the same user and group as Radarr and Sonarr
(usually 1000:1000), the ones that own your media. Files of someone else are skipped, not changed, and tried again later.

## What it keeps

Courierr keeps small files in `/config`: its settings (and, if that file ever can't be read, a copy of it as
`settings.json.bad`, before a new one is written), where it is in Seerr's and Jellyfin's news, the requests it's waiting
to announce, an index of your Jellyfin library, the deletions being checked (and when the last hour's removals happened, for the limit of 5), the
files it has looked at, the recent activity, and its logs (`/config/logs/courierr.txt`, rotated at 1 MB). Keep `/config`
on a volume, so nothing is missed across restarts.

## Health checks

- `GET /ping` answers `OK`.
- The image's own health check is healthy while Courierr itself works. Seerr, Jellyfin or MQTT being away doesn't make it
  unhealthy: restarting Courierr wouldn't bring them back.
- System → Status on the page shows each app's status, what needs a look, and whether a newer Courierr is out.

To try things without changing anything:

```sh
docker exec courierr node src/check.mjs status                  # its status
docker exec courierr node src/check.mjs services                # can it reach every Radarr, Sonarr, Jellyfin?
docker exec courierr node src/check.mjs deletion <jellyfin id>  # what deleting that item would do
docker exec courierr node src/check.mjs tracks <file>           # which languages that file would keep
```

## Works well with

Courierr leaves each app its own job:

- **[Seerr](https://github.com/seerr-team/seerr)** (the successor of Jellyseerr and Overseerr): Courierr reads its
  requests and its settings. Use Seerr 3 or Jellyseerr 2.6 or newer: older ones don't say when a requested season is all
  there.
- **[Janitorr](https://github.com/Schaka/janitorr)** deletes what nobody watches. Courierr understands its Leaving Soon
  copies, tells you what's leaving soon, reminds whoever requested it to play it (WhatsApp), and says when Janitorr
  removed something.
- **[Bazarr](https://www.bazarr.media)** downloads subtitles. Courierr uses its language profiles for the languages
  files keep and for Jellyfin's subtitles.
- **[Unpackerr](https://github.com/Unpackerr/unpackerr)** and **[Recyclarr](https://github.com/recyclarr/recyclarr)**
  are good neighbours. They solve other problems, and Courierr doesn't replace them.

## Questions

**Does it re-encode my files?** No. It copies the tracks it keeps, bit for bit. What it removes is gone, though: only
tracks in languages your Bazarr profile doesn't list, and that aren't the original audio.

**Do I need Home Assistant?** No. The page shows everything, and messages can go to ntfy, Discord, Telegram, Gotify,
Apprise or a webhook instead.

**Is the page safe?** Only a Jellyfin administrator can sign in. Wrong passwords are slowed down. A change has to
come from the page itself. Keys and passwords are never shown, except the API key on Settings → General. It's plain
HTTP, so keep it on your home network, or put it behind your reverse proxy with HTTPS. The Test buttons and the
download client connect to the addresses you type, so only a signed-in administrator can use them (or, at the first
start, whoever has the setup token from the log).

**Why not a Jellyfin plugin or webhooks?** Courierr reads each app through its normal API. There are no webhook
addresses to keep in sync, and no plugin to update with every Jellyfin release.

**Will it delete my files?** Only the jobs you tick, and only as described above.

**My torrent is still seeding. Will its file be cleaned up?** Not yet. Doing it now would leave the torrent's copy
behind and use twice the space. Once the torrent is gone, the file is cleaned up.

**I don't use Janitorr, Bazarr or a torrent client.** That's fine. The parts that need them simply stay off.

**Can I write my own messages?** Untick Readable notifications and build your own from `arr/event/...`.

**Does Courierr call home?** Only to ask GitHub whether a newer Courierr is out, every 6 hours, to show "update
available" on System → Status. Turn it off in Settings → General → **Check for updates**.

**I have more than one Radarr or Sonarr (4K, anime).** Courierr uses every one Seerr knows: their files, their
deletions and their downloads, each named on the page. The Home Assistant sensors and the request messages use the
default, non-4K one.

## Development

```sh
node --test                          # fake Seerr, Radarr, Sonarr, Jellyfin, Bazarr, Transmission, qBittorrent and MQTT
npx prettier@3.10.3 --write .        # the code's format (CI checks it)
node docs/screenshots/demo.mjs 8499  # the page with made-up data, on http://127.0.0.1:8499
```

`src/app.mjs` puts everything together, and `src/jobs.mjs` starts and stops each feature's job. Each job is a file in
`src/` (`tracks.mjs`, `downloads.mjs`, `deletion.mjs`, …), with its parts in the folder of the same name: `rules.mjs`
decides, `words.mjs` says it. The page is plain JavaScript in `src/ui`, one file per page in `pages/`.

To release, set the version in `package.json`, add its section to [CHANGELOG.md](CHANGELOG.md), then push a matching
tag (`git tag v1.2.3 && git push --tags`). CI builds the image for amd64 and arm64 and pushes it to
`ghcr.io/mindtricksdev/courierr` (`1.2.3`, `1.2`, `1`, `latest`), then makes the GitHub Release from the changelog.

Found a security problem? See [SECURITY.md](SECURITY.md).

## License

MIT
