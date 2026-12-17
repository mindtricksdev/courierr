# Courierr

**Your arr stack's news, on MQTT, told once and told right.** Courierr watches **Jellyfin** and **Seerr** (the
successor of Jellyseerr / Overseerr), works out what actually happened, and publishes it: ready-to-send messages, clean
events for your automations, and **Home Assistant sensors**. When you delete something in Jellyfin, it can also
**clean up Radarr, Sonarr and Seerr**, carefully enough that a copy or an upgrade is never mistaken for a deletion.

Three settings, no ports, no plugins, no dependencies.

## Why

If you run Jellyfin with Radarr, Sonarr and Seerr, you probably know these:

- **Notifications are scattered.** Seerr has its webhook, Jellyfin has a plugin, each arr has its own, and each speaks
  its own format. Courierr gives you **one stream of events on MQTT** (`arr/event/...`) and **one stream of messages**
  (`arr/notify`), already worded, for phones, Discord bridges, Node-RED or anything else that can read MQTT.
- **Deleting in Jellyfin only half-deletes.** The file goes, but Radarr or Sonarr still has the movie or show (and may
  download it again), and Seerr still says it's available, so nobody can request it again. With cleanup on, a real
  deletion in Jellyfin **removes it from Radarr/Sonarr and clears the Seerr entry**, so it can be **requested again**.
- **Copies and upgrades look like deletions.** Janitorr's *Leaving Soon* symlinks disappear, and an upgrade swaps the
  file and gives it a new Jellyfin id. A naive script would wipe your library. Courierr waits, has Radarr/Sonarr
  rescan, checks their history, and **does nothing when it can't be sure** ([Safety rules](#safety-rules)).
- **Leaving Soon aware.** Works with [Janitorr](https://github.com/Schaka/janitorr): something showing up in a Leaving
  Soon library is "leaving soon" (one message per movie or season), not "new on Jellyfin".
- **"Available" with the real wait time.** When a request is ready, the message says who asked and **how long it
  really took**: from the request to Radarr's or Sonarr's import, not to whenever Seerr noticed. It also carries the
  requester, so your automation can message them directly.
- **Playback, requests, failures.** Someone started, resumed, stopped or finished watching; a request was made,
  became available or failed; an issue was reported; a login failed; subtitles failed to download.
- **Home Assistant sensors with no YAML.** Shows, movies, both download queues, Seerr's requests and the latest
  status appear on their own through MQTT discovery, as one device called **arr**.

## Install in a minute

Add it to the compose file that already runs Seerr:

```yaml
services:
  courierr:
    image: ghcr.io/mindtricksdev/courierr:2
    container_name: courierr
    environment:
      - SEERR_URL=http://seerr:5055
      - SEERR_API_KEY=your-seerr-api-key # Seerr > Settings > General > API Key
      - MQTT_URL=mqtt://user:password@192.168.1.10:1883
    volumes:
      - ./courierr:/config # optional, see "State"
    restart: unless-stopped
```

That's all. Radarr, Sonarr and Jellyfin (their addresses and API keys) are read from **Seerr's own settings**, so
Courierr must reach them **at the addresses Seerr uses**: put it on the same Docker network as Seerr. Then
`docker logs courierr` shows what it found, and Home Assistant shows a new **arr** device.

To turn on the cleanup after deletions in Jellyfin, add `CLEANUP_ON_JELLYFIN_DELETE=true` (try it with
`CLEANUP_DRY_RUN=true` first: everything is checked, nothing is removed, and the messages say what would have
happened; see [Try the cleanup first](#try-the-cleanup-first)). A deletion being checked when the container stops
isn't lost: it's kept in `/config` and checked again when Courierr starts (see [State](#state)).

## How it fits

```mermaid
flowchart LR
  subgraph stack [Your media stack]
    J[Jellyfin]
    S[Seerr]
    RS[Radarr / Sonarr]
  end
  C((Courierr))
  B[(MQTT broker)]
  HA[Home Assistant]
  A[Your automations]

  C -- "socket: activity log<br>API: library every 30 s" --> J
  C -- "API: requests and issues<br>every 60 s; its settings" --> S
  C -- "API: queues, rescans,<br>cleanup" --> RS
  C -- "arr/notify, arr/event/...,<br>arr/state/..., discovery" --> B
  B --> HA
  B --> A
```

Every arrow starts at Courierr: it only **connects out**. Nothing needs to reach it: no port, no webhook to set up, no
Jellyfin plugin, no Jellyfin user, no media folder mounted. Plain Node 24, no packages, one small non-root image
(amd64 and arm64).

**Downloads in progress** are the **Radarr queue** and **Sonarr queue** sensors. They work with any download client
(qBittorrent, Transmission, Deluge, uTorrent, SABnzbd, NZBGet...), because Radarr and Sonarr already track it for you.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `SEERR_URL` | **required** | Seerr's address, e.g. `http://seerr:5055`. |
| `SEERR_API_KEY` | **required** | Seerr > Settings > General > API Key. |
| `MQTT_URL` | **required** | `mqtt://user:password@host:1883`. Percent-encode special characters in the password (`@` is `%40`). Plain MQTT only (no `mqtts://`). |
| `CLEANUP_ON_JELLYFIN_DELETE` | `false` | `true`: a real deletion in Jellyfin removes the movie or show from Radarr/Sonarr and clears its Seerr entry ([Safety rules](#safety-rules)). `false`: a deletion is only reported (`arr/event/jellyfin/item_deleted`). |
| `CLEANUP_DRY_RUN` | `false` | With `CLEANUP_ON_JELLYFIN_DELETE=true`: a rehearsal of the cleanup ([below](#try-the-cleanup-first)). |
| `MQTT_SEND_READABLE_NOTIFICATIONS` | `true` | Publishes ready-to-send messages on `arr/notify`. `false`: no messages, only events and sensors (for when you'd rather word things yourself). |
| `MQTT_SYNC_HA_SENSORS` | `true` | Publishes Home Assistant MQTT discovery for the arr sensors (the **arr** device, prefix `homeassistant`). `false`: no discovery configs (sensor values still go to `arr/state/...`). |
| `TZ` | `UTC` | Your time zone, for the times in messages and logs, e.g. `Europe/London`. |
| `SEERR_PUBLIC_URL` | Seerr's Application URL | Where a message's "View" button points (`https://requests.example.com`), if Seerr's settings don't have it. None: no button. |
| `JELLYFIN_PUBLIC_URL` | Jellyfin's external URL in Seerr | Where posters in messages load from (`https://jellyfin.example.com`), if Seerr's settings don't have it. None: no images. |

Nothing else is a setting: the timings (Seerr read every minute, Jellyfin's library every 30 s, a deletion confirmed
after 30 s gone, sensors refreshed every 5 minutes) and the state directory (`/config`) are fixed. Any other variable
is ignored.

### Try the cleanup first

`CLEANUP_DRY_RUN=true` (together with `CLEANUP_ON_JELLYFIN_DELETE=true`) runs the whole cleanup for real except the
last step: every deletion in Jellyfin is checked against every [safety rule](#safety-rules), Radarr/Sonarr rescan, and
Courierr decides everything, then **removes nothing**. The log and the message on `arr/notify` say what it **would**
have removed ("Radarr would remove it (dry run). Its Seerr entry would be removed (dry run)."). Watch a few
deletions that way, then drop `CLEANUP_DRY_RUN` to let it act:

```yaml
    environment:
      - CLEANUP_ON_JELLYFIN_DELETE=true
      - CLEANUP_DRY_RUN=true # decides and reports, removes nothing; remove this line once you trust it
```

## State

Courierr keeps a few small files in `/config`: where it is in Seerr's requests and in Jellyfin's activity log, an index
of Jellyfin's library (so a deleted item can still be described and looked up, with its size and whether it was in
Leaving Soon), the deletions being checked, the last
status text, and a status file for the health check.

- **With a volume** on `/config` (as above), nothing is missed across restarts or recreates: whatever happened while
  Courierr was down is reported when it starts again. A deletion that was being checked when it stopped (its 30 s wait,
  the rescan) is checked again on start, waiting only what was left of the 30 s, so a stop never has to wait for one
  and needs no `stop_grace_period`.
- **Without a volume**, Courierr works just the same. Its state lives in the container, so it survives a restart, but
  after the container is **recreated** (a new image, a changed setting) it rebuilds the library index and starts the
  Seerr and activity cursors from "now": events from the downtime are **skipped, not replayed**, and the first start
  reports nothing from before. A deletion being checked when the container was recreated is dropped: nothing is
  removed for it.

The volume must be writable by uid 1000 (the image's user).

## What it tells

Example messages, with made-up titles, as the phone shows them (title, then text). Numbers read the way people say them: sizes as "850 MB", "4.2 GB", "12 GB", "1.3 TB"; times as "under a minute", "42 min", "2 h 5 min", "3 days", "2 weeks", "11 months", "a year".

| When | Message on `arr/notify` | Notes | Event |
|---|---|---|---|
| A request is auto-approved in Seerr | **The Glass Orchard (2024) was requested**<br>Ana asked for this movie. It was approved automatically. | Seerr's poster, a "View" button to Seerr | `seerr/requested` |
| A request is available | **The Glass Orchard (2024) is now available**<br>Requested by Ana. It took 2 h 5 min. | Seerr's poster, "View" button; WhatsApp to the requester (`whatsapp_to`: their Seerr email) with `"The Glass Orchard (2024)" is ready to watch`; a logbook entry. The time runs from the request to Radarr's or Sonarr's import | `seerr/available` |
| A request failed | **The request for The Glass Orchard (2024) failed**<br>Seerr couldn't hand it to Radarr. Try requesting it again, or check Radarr. | Red | `seerr/failed` |
| An issue was reported | **Ana reported an audio problem with The Glass Orchard (2024)**<br>"No sound in the last scene" | The text is the reporter's comment | `seerr/issue` |
| Something new in Jellyfin | **The Glass Orchard (2024) was added to Jellyfin**<br>*its overview*<br><br>**New episode of Harbor Lights**<br>Season 2, episode 3, "The Tide", is ready to watch. | The poster from Jellyfin, a "View on IMDB" button. A new show once, not once per season and episode | `jellyfin/item_added` |
| Janitorr put it in Leaving Soon | **Harbor Lights season 2 is leaving soon**<br>It will be deleted in about 2 weeks unless someone watches it. To keep it, tag it janitorr_keep in Sonarr. | One per movie or show season | `jellyfin/leaving_soon` |
| Someone plays something | **sam is watching Harbor Lights S02E03**<br>"The Tide" on Living Room TV (Jellyfin Android TV).<br><br>**sam resumed …** / **sam finished …** | Low importance, the poster; one notification per user (the newest replaces the last). Resumed: within 6 h of stopping the same item. A stop alone sends nothing | `jellyfin/playback_started`, `..._resumed`, `..._stopped`, `..._finished` |
| A failed login | **Failed Jellyfin sign-in as sam**<br>Someone tried to sign in as sam from 203.0.113.7 with the wrong password. If it wasn't them, check who has access. | High importance, stays until dismissed; a logbook entry | `jellyfin/authentication_failure` |
| Subtitles that failed | **Subtitles for Harbor Lights S02E03 couldn't be downloaded**<br>Jellyfin couldn't download subtitles for Harbor Lights S02E03 "The Tide" from OpenSubtitles. | | `jellyfin/subtitle_failure` |
| Something deleted in Jellyfin (cleanup on) | **The Glass Orchard was deleted**<br>Removed from Radarr. 2.1 GB freed. Its Seerr entry was removed, so it can be requested again. Ana had requested it. | Green when removed, grey when nothing was, red when it couldn't be checked (the text says why). A season or episode: "Harbor Lights season 2 was deleted", "Sonarr stopped monitoring season 2, so it isn't downloaded again." | `jellyfin/item_deleted` |
| Janitorr deleted it | **Janitorr removed The Glass Orchard**<br>4.2 GB freed. Its Seerr entry was removed, so it can be requested again. Ana had requested it.<br><br>**Janitorr removed Harbor Lights season 2**<br>12 GB freed. Sonarr stopped monitoring season 2, so it isn't downloaded again. | Janitorr's doing when that very item had a copy in a Leaving Soon library (or lately did: the movie; the season or episode; a whole show, each of its seasons); otherwise the title is "The Glass Orchard was deleted" (removed in Radarr/Sonarr by hand: "Already removed from Radarr."). The space freed is Radarr's/Sonarr's size while they still had it, else Jellyfin's (kept in the library index) | `jellyfin/item_deleted` |

Every Seerr event also sets the **status** sensor (e.g. "The Glass Orchard (2024) was requested").

### Sending them to your phone

Every message on `arr/notify` is **exactly the data of a Home Assistant notify action**: `title`, `message`, and
`data` with the companion app's options (`tag`, `group`, `channel`, `importance`, `color`, `notification_icon`, the
poster as `image`, `actions`). It's ready to send as a push **as it is**, poster included: no templates, no field
mapping. In Home Assistant:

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

Courierr's own extras ride inside `data` too, for an automation that does more than the push: `whatsapp_to` (the
requester's Seerr email or name) with `whatsapp_message`, and `logbook` (`{ name, message, entity_id }`). The
companion app ignores them.

## MQTT topics

| Topic | Retained | Payload |
|---|---|---|
| `arr/notify` | no (QoS 1) | A message: a notify action's data, nothing else at the top level: `{ title, message, data: { tag, group, channel, color, notification_icon, importance?, persistent?, image?, actions?, whatsapp_to?, whatsapp_message?, logbook?: { name, message, entity_id? } } }` |
| `arr/event/<source>/<type>` | no (QoS 1) | What happened, as JSON (empty fields left out), with `source`, `type`, `at` |
| `arr/state/<name>` | yes | A sensor's value |
| `homeassistant/sensor/arr/<name>/config` | yes | Discovery: one device, **arr**; entities `sensor.arr_<name>` |
| `arr/status` | yes | `online`, or `offline` (last will, and on stop): the sensors show unavailable instead of stale numbers |

The sensors:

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

## Safety rules

With `CLEANUP_ON_JELLYFIN_DELETE=true`, something gone from Jellyfin is removed from the rest of the stack **only when
it really was deleted**:

- **A Leaving Soon copy is never a deletion.** A library whose name says "leaving soon" or whose folder is
  `leaving_soon` / `leaving-soon` (Janitorr's) holds symlinks; when one goes, nothing else happens.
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

Courierr never deletes media itself: files are only ever removed by Radarr/Sonarr, for an item already gone from
Jellyfin, after all the checks above.

## How it gets its news

**Seerr** is polled every minute: the requests changed since the last change seen, the ones still processing, the new
issues (a quiet minute is about five calls; a followed request in neither list is asked on its own when it leaves the
processing list, else a couple per minute in turn). `/config/seerr.json` keeps a bounded window (a request done with:
30 days after its last change; any other: 180; at most 1000). Each change
becomes exactly the payload Seerr's webhook would have sent (its default JSON: `notification_type` `MEDIA_AUTO_APPROVED`
/ `MEDIA_APPROVED` / `MEDIA_PENDING` / `MEDIA_AVAILABLE` / `MEDIA_DECLINED` / `MEDIA_FAILED` / `ISSUE_CREATED`, `subject`,
`message`, `image`, `media`, `request`, `issue`) and goes to the same handler the webhook would. Polling leaves Seerr's
single webhook slot free for something else. (The handler is ready for a push source too, Seerr's webhook, but that
isn't a setting: polling is how it works.)

**Jellyfin**, with the API key Seerr has for it:

- Its **socket**, subscribed to the activity log: playback, failed logins and subtitle failures arrive within a second.
  If the socket drops, the log is read over the API meanwhile and after reconnecting, so nothing is missed.
- Its **library**, compared every 30 s (one API call, about 50 ms for 600 items). Each change becomes exactly what
  Jellyfin's [Webhook plugin](https://github.com/jellyfin/jellyfin-plugin-webhook) would send (`NotificationType`
  `ItemAdded` / `ItemDeleted`, `ItemId`, `ItemType`, `Name`, `Year`, `SeriesName`, `SeasonNumber`, `EpisodeNumber`,
  `Overview`, `Provider_tmdb`, `Provider_imdb`, `Provider_tvdb`...) and goes to the same handler a webhook would. Like
  the plugin, a new movie or show is held until Jellyfin has fetched its metadata (its provider ids), for up to
  5 minutes. A new show's seasons and episodes are reported together, once. More than 50 items (and 30% of the
  library) appearing or vanishing at once is taken as a rescan or a disk problem: taken in silently, nothing reported,
  nothing removed.

**Radarr and Sonarr** (their addresses and keys) come from Seerr's settings (the default non-4K servers), re-read every
10 minutes and whenever one refuses its key, so a key rotated in Seerr is followed.

## Health and checks

Courierr writes `/config/status.json` every 30 s, and the image's `HEALTHCHECK` reads it: healthy when Seerr was polled
and Jellyfin's library read in the last 5 minutes and the broker is connected (or was, within 10 minutes).
`docker logs courierr` shows everything it does, one line each.

Try it live, changing nothing and sending nothing:

```sh
docker exec courierr node src/check.mjs status                # its status file
docker exec courierr node src/check.mjs services              # where Radarr, Sonarr, Jellyfin are; do they answer
docker exec courierr node src/check.mjs deletion <jellyfin id> # what deleting that item would do (a rescan runs)
docker exec courierr node src/check.mjs seerr <request id>     # the payload the poller makes, and the message
```

## FAQ

**Do I need Home Assistant?** No. Anything that reads MQTT can use the messages and events; set
`MQTT_SYNC_HA_SENSORS=false` to skip the discovery configs.

**Do I need the Jellyfin Webhook plugin, or a Seerr webhook?** No. Courierr reads both over their APIs. You can remove
the plugin if Courierr was its only use.

**Which download clients work?** All of them: the queue sensors come from Radarr and Sonarr.

**Will it delete my files?** Only with `CLEANUP_ON_JELLYFIN_DELETE=true`, only for something you already deleted in
Jellyfin, and only through Radarr/Sonarr after the [safety rules](#safety-rules). Start with `CLEANUP_DRY_RUN=true` if in
doubt.

**I don't use Janitorr.** Nothing to set: without a Leaving Soon library, that part simply never triggers.

**Can I change the wording?** Set `MQTT_SEND_READABLE_NOTIFICATIONS=false` and build your own messages from `arr/event/...`, which carry every
fact the messages use.

**Upgrading from 2.0?** `arr/notify` is now a notify action's data: `title` and `message` stay at the top, everything
else moved into `data` (`icon` is `data.notification_icon`; `whatsapp_to`, `whatsapp_message`, `logbook` are in
`data` too). An automation that copied the fields one by one becomes the one line above. The messages are reworded (no
emoji in titles). `stop_grace_period` can go.

**Upgrading from 1.x?** 2.0 removes settings, with no fallback: `SEND_NOTIFICATIONS` (or `NOTIFY`) is now
`MQTT_SEND_READABLE_NOTIFICATIONS`, `CREATE_HOME_ASSISTANT_SENSORS` (or `MQTT_DISCOVERY`) is `MQTT_SYNC_HA_SENSORS`,
`DRY_RUN` is `CLEANUP_DRY_RUN`. `HOME_ASSISTANT_DISCOVERY_PREFIX`, the `*_SECONDS` timings, `SEERR_WEBHOOK_PORT`/`TOKEN`
and `CONFIG_DIR` are gone (fixed values; ignored if still set). From 1.0, also mount your state at `/config` instead of
`/data` (the files are the same).

**Upgrading from 1.0?** `TRANSMISSION_URL`
and `AVAILABLE_SHORT_MESSAGE` are gone: the download queues replace the torrent count, and the short message is
`"<title>" is ready to watch`. The old `torrents` sensor is removed from Home Assistant automatically.

## Development

```sh
node --test      # fake Seerr, Radarr, Sonarr, Jellyfin (with a real websocket), and an MQTT broker
```

A version tag (`git tag v1.2.3 && git push --tags`) builds the image for amd64 and arm64 and pushes it to
`ghcr.io/mindtricksdev/courierr` (`1.2.3`, `1.2`, `1`, `latest`).

## License

MIT
