# Courierr

What your media stack's events mean, told over MQTT. Courierr watches **Jellyfin** and **Seerr** (Jellyseerr /
Overseerr's successor), words a message for what happened (something requested, available, leaving soon, played,
deleted), publishes **Home Assistant sensors** for the arr stack, and, if you let it, **cleans up after a deletion in
Jellyfin**: the movie leaves Radarr, the show leaves Sonarr, and the request leaves Seerr, so it can be asked for again.
It never mistakes a copy (Janitorr's Leaving Soon) or an upgrade for a deletion.

- **Three settings.** Seerr's address and API key, and an MQTT URL. Radarr, Sonarr and Jellyfin (where they are and their
  API keys) are read from Seerr's own settings.
- **No inbound connections.** No port, no webhook, no Jellyfin plugin, no Jellyfin user, no media folder mounted. Courierr
  only connects out: Jellyfin's socket and API, Seerr's API (polled every minute), Radarr's and Sonarr's APIs, the broker.
- **No dependencies.** Plain Node 24, no packages, no build. One small image, non-root.

```
                 socket (activity log) + Items API ┌──────────┐  arr/notify      → your automation (phones, …)
 Jellyfin ◄────────────────────────────────────────┤          │  arr/event/…     → anything that wants to react
 Seerr    ◄──── API, polled every 60 s ─────────────┤ Courierr ├─► arr/state/…     → Home Assistant sensors (discovery)
 Radarr / Sonarr ◄── API (addresses & keys from Seerr)│          │  arr/status      online / offline (last will)
 Transmission ◄── RPC (optional: torrent count) ────┘──────────┘
```

## What it tells

| When | Message (`arr/notify`) | Event (`arr/event/…`) |
|---|---|---|
| A request is auto-approved in Seerr | "Ember Tide (2021) Requested" | `seerr/requested` |
| It's available | "✅ Ember Tide (2021) is Now Available", with how long it took (from the request to Radarr's or Sonarr's import, not to when Seerr noticed) and who asked; `whatsapp_to` the requester | `seerr/available` |
| A request failed / an issue was reported | "❌ … Request Failed" / "🚨 … Issue Reported" | `seerr/failed`, `seerr/issue` |
| Something new in Jellyfin | "Ember Tide is now available on Jellyfin" (a new show once, not every episode with it) | `jellyfin/item_added` |
| Janitorr put it in Leaving Soon | "Ember Tide is leaving soon" (per movie, per show season) | `jellyfin/leaving_soon` |
| Someone plays something | "dan watching Far Meridian S01E01 - Pilot on TV using Android TV." (started, resumed: within 6 h of a stop of the same item by the same user, finished) | `jellyfin/playback_started`, `…_resumed`, `…_stopped` (at 0:21:00), `…_finished` |
| A failed login, subtitles that failed | "🚨 Jellyfin Authentication Failure", "⚠️ Subtitle Download Failed" | `jellyfin/authentication_failure`, `jellyfin/subtitle_failure` |
| Something deleted in Jellyfin (with cleanup on) | "🗑️ Ember Tide deleted": freed 2.0 GB, requested by …, Radarr: removed, Seerr: request removed | `jellyfin/item_deleted` |

Every Seerr event also sets the **status** sensor ("Ember Tide (2021) Requested"). Messages go nowhere by themselves: an
automation on `arr/notify` delivers them (below), or set `NOTIFY=false` and use the events only.

## Add it to an arr stack

```yaml
services:
  courierr:
    image: ghcr.io/mindtricksdev/courierr:1
    container_name: courierr
    environment:
      - TZ=Europe/London
      - SEERR_URL=http://seerr:5055
      - SEERR_API_KEY=${SEERR_API_KEY}
      - MQTT_URL=mqtt://courierr:${COURIERR_MQTT_PASSWORD}@192.168.1.10:1883
      # Optional
      - CLEANUP_ON_JELLYFIN_DELETE=false
      - TRANSMISSION_URL=http://user:${TRANSMISSION_PASS}@transmission:9091
    volumes:
      - ./courierr:/data
    # A deletion being checked waits out its settle time (30 s) before a stop
    stop_grace_period: 90s
    restart: unless-stopped
```

Courierr must reach Radarr, Sonarr and Jellyfin **at the addresses Seerr has for them** (Seerr → Settings → Services /
Jellyfin): put it on the same network as Seerr. `./courierr` must be writable by uid 1000.

## Settings

| Variable | | |
|---|---|---|
| `SEERR_URL` | required | Seerr's address, `http://seerr:5055` |
| `SEERR_API_KEY` | required | Seerr → Settings → General → API Key |
| `MQTT_URL` | required | `mqtt://user:password@host:1883` (percent-encode special characters in the password) |
| `CLEANUP_ON_JELLYFIN_DELETE` | `false` | `true`: a real deletion in Jellyfin removes the item from Radarr/Sonarr and Seerr (below). Off, a deletion is only an event. |
| `TRANSMISSION_URL` | none | `http://user:password@transmission:9091`: the `torrents` sensor. Without it, no such sensor value. |
| `MQTT_DISCOVERY` | `homeassistant` | Home Assistant's discovery prefix; `false` publishes no discovery configs (the values still go to `arr/state/…`). |
| `NOTIFY` | `true` | `false`: no messages on `arr/notify` (events and sensors as usual). |

Advanced, rarely needed:

| Variable | Default | |
|---|---|---|
| `SEERR_PUBLIC_URL` | Seerr's Application URL | Where a message's "View" button points (`https://requests.example.com`). None: no button. |
| `JELLYFIN_PUBLIC_URL` | Seerr's Jellyfin external URL | Where posters are loaded from (`https://jellyfin.example.com`). None: no images on Jellyfin's messages. |
| `AVAILABLE_SHORT_MESSAGE` | `"{title}" is available` | `whatsapp_message` of the available message, for a short channel. |
| `DRY_RUN` | `false` | Every check runs, nothing is removed; the message says what would have been. |
| `SETTLE_SECONDS` | `30` | How long a deletion must stay one before it's acted on. |
| `SEERR_POLL_SECONDS`, `LIBRARY_POLL_SECONDS`, `SENSORS_SECONDS` | `60`, `30`, `300` | |
| `SEERR_WEBHOOK_PORT`, `SEERR_WEBHOOK_TOKEN` | off | Take Seerr's webhook instead of polling (below). |
| `DATA_DIR` | `/data` | |

## How it gets its news

**Seerr is polled** every minute: the requests changed lately, the requests still being processed, the newest issues.
What changed becomes exactly the payload Seerr's webhook would have sent (its default JSON template:
`notification_type` `MEDIA_AUTO_APPROVED` / `MEDIA_APPROVED` / `MEDIA_PENDING` / `MEDIA_AVAILABLE` / `MEDIA_DECLINED` /
`MEDIA_FAILED` / `ISSUE_CREATED`, `subject`, `message`, `image`, `media`, `request`, `issue`) and goes to the same handler
a webhook would. What was seen is kept in `/data/seerr.json`: each event is told once, a restart tells what happened
while Courierr was stopped, and the very first poll tells nothing from before. Polling leaves Seerr's single webhook
slot free. To use the webhook instead: set `SEERR_WEBHOOK_PORT` (and a `SEERR_WEBHOOK_TOKEN`), publish that port, point
Seerr's webhook at `http://courierr:<port>/seerr` with the token as its Authorization header and the default payload;
polling is then off.

**Jellyfin**, with the API key Seerr has for it:
- its **socket** (`/socket`, one outgoing connection, reconnected with backoff), subscribed to the activity log.
  Jellyfin signals each new entry there without its content, so each signal reads the new entries from the REST
  activity log (as does every reconnect, and every library read while the socket is down). Playback starts and stops,
  failed logins and subtitle failures come from there. The last entry handled is kept in `/data/activity.json`.
- its **library**, read every 30 s (one Items call: about 50 ms for 600 items). Jellyfin's socket doesn't tell an API
  key about library changes, so Courierr keeps an index (id → name, type, year, TMDB/TVDB/IMDB ids, path, library, show
  and season) in `/data/library.json` and compares: what's new was added, what's missing was removed (and can still be
  described and looked up). More than 50 items (and 30%) appearing or vanishing at once is taken as Jellyfin rescanning
  or its disk in trouble: taken in silently, nothing told, nothing removed.
- **Leaving Soon**: a library whose name says "leaving soon" or whose folder is `leaving_soon` / `leaving-soon`
  (Janitorr's, e.g. "Movies (Leaving Soon)"). What appears there is "leaving soon", not "available"; what leaves it is
  never a deletion.
- **Playback**: started / resumed / stopped / finished per user and item. Finished: Jellyfin's play count for that user
  went up (or, without the start seen, it's played with no resume point); stopped: with the user's resume position. A
  play read more than 10 minutes late (Courierr was stopped) is followed but not told.

**Radarr, Sonarr and Jellyfin's addresses and keys** come from Seerr (`/api/v1/settings/radarr`, `/sonarr`,
`/jellyfin`; the default non-4K Radarr and Sonarr): read at start, every 10 minutes, and again when one of them refuses
its key or doesn't answer (at most once a minute). A key rotated in Seerr is followed.

## Never a copy, never a guess

With `CLEANUP_ON_JELLYFIN_DELETE=true`, something gone from Jellyfin's library is removed from the whole system only
when it really was deleted:

- **A Leaving Soon copy is never a deletion.** Janitorr's Leaving Soon libraries hold symlinks; when something leaves
  that list its copy goes, and nothing else happens. (That's how *Glass Comet* was once "deleted".)
- **Settled:** it must still be gone after 30 s, and Jellyfin must not have it again by then (an upgrade replaces the
  file: Jellyfin drops the old item and adds a new one, same TMDB/TVDB id).
- **Asked again, after a rescan:** Radarr/Sonarr rescan that one movie or show (`RescanMovie` / `RescanSeries`, waited
  for), then are asked. **Still has a file → nothing removed** (only a copy went). A season or episode: Sonarr's episodes
  still having files.
- **Can't tell → nothing removed**, and the message says why (red): Radarr/Sonarr don't answer, the rescan failed or
  didn't finish within 3 minutes, its root folder is unreachable (a disk not mounted must not read as "every file gone").
- **Not an upgrade:** imported, upgraded or renamed in its history in the last 10 minutes → nothing removed.
- Found in Radarr by its TMDB id (else title and year, a single match), in Sonarr by the show's TVDB id (else title and
  year, a single match). Not known which → nothing done.
- Then: the movie or show is removed from Radarr/Sonarr with `deleteFiles=true` (only leftovers remain: subtitles,
  `.nfo`) and **no import exclusion**; a season or episode is **unmonitored** (so it isn't downloaded again); and the
  **Seerr entry is deleted** so it can be requested again, only with Radarr's/Sonarr's: they had it and don't now, or
  they didn't have it and their log says they removed it in the last 24 hours (Janitorr removes from Radarr/Sonarr
  first, then Jellyfin drops it: re-requesting after Janitorr works).

`DRY_RUN=true` runs all of it and removes nothing.

## MQTT

| Topic | Retained | Payload |
|---|---|---|
| `arr/notify` | no (QoS 1) | A message, ready to send: `{ title, message, icon, color, tag, group, importance?, persistent?, image?, actions?, whatsapp_to?, whatsapp_message?, logbook?: { name, message, entity_id? } }` |
| `arr/event/<source>/<type>` | no (QoS 1) | What happened, as JSON (fields without a value left out), with `source`, `type`, `at` |
| `arr/state/<name>` | yes | A sensor's value: `shows`, `movies`, `sonarr_queue`, `radarr_queue`, `requests`, `requests_processing`, `torrents`, `status` |
| `homeassistant/sensor/arr/<name>/config` | yes | Discovery: one device, **arr**; entities `sensor.arr_<name>` |
| `arr/status` | yes | `online`, or `offline` (last will, and on stop) |

The events:

| Topic | Fields |
|---|---|
| `arr/event/jellyfin/playback_started`, `…_resumed`, `…_stopped`, `…_finished` | `text` ("dan stopped Far Meridian S01E01 - Pilot at 21:00"), `user`, `item` `{ id, title, name, type, series, season, episode, year }`, `device`, `client`, `position` (stopped), `runtime`, `image` |
| `arr/event/jellyfin/item_added`, `…/leaving_soon` | `item` (with `tmdb`, `imdb`, `tvdb`) |
| `arr/event/jellyfin/item_deleted` | `item`, `outcome`: `removed`, `not_removed` (not in Radarr/Sonarr, or that failed), `copy` (a Leaving Soon copy, or Radarr/Sonarr still have its files), `not_deleted` (Jellyfin has it again, or an import/upgrade/rename a moment ago), `cant_tell`, `cleanup_off`, `unmonitored` / `not_unmonitored` (seasons, episodes: with `seasons`, `episodes`), `detail` |
| `arr/event/jellyfin/authentication_failure`, `…/subtitle_failure` | `user`, `ip` / `item`, `provider` |
| `arr/event/seerr/requested`, `…/available`, `…/failed`, `…/issue` | `subject`, `media_type`, `tmdb`, `tvdb`, `message`, `image`, `url`, `requester`; available also `took` ("1 h 25 min"), `took_seconds` |

Delivering the messages in Home Assistant, a minimal automation:

```yaml
automation:
  - alias: Courierr messages
    triggers:
      - trigger: mqtt
        topic: arr/notify
    actions:
      - action: notify.mobile_app_my_phone
        data:
          title: "{{ trigger.payload_json.title }}"
          message: "{{ trigger.payload_json.message }}"
          data:
            tag: "{{ trigger.payload_json.tag }}"
            group: "{{ trigger.payload_json.group }}"
            image: "{{ trigger.payload_json.image | default('') }}"
            actions: "{{ trigger.payload_json.actions | default([]) }}"
```

## Health and checks

No port: Courierr writes `/data/status.json` every 30 s, and the image's `HEALTHCHECK` runs `node src/health.mjs`, which
is healthy when that file is fresh and says ok: Seerr polled and Jellyfin's library read in the last 5 minutes, the
broker connected (or within the last 10 minutes). `docker logs courierr` says everything it does, one line each.

Trying it live, changing nothing and sending nothing:

```sh
docker exec courierr node src/check.mjs services              # where Radarr, Sonarr, Jellyfin are; do they answer
docker exec courierr node src/check.mjs deletion <jellyfin id> # what deleting that item would do (a rescan runs)
docker exec courierr node src/check.mjs seerr <request id>     # the payload the poller makes, and the message
docker exec courierr node src/check.mjs status
```

## Development

```sh
node --test      # fake Seerr, Radarr, Sonarr, Jellyfin (with a real websocket), and an MQTT broker
```

A version tag (`git tag v1.2.3 && git push --tags`) builds the image for amd64 and arm64 and pushes it to
`ghcr.io/mindtricksdev/courierr` (`1.2.3`, `1.2`, `1`, `latest`).

## License

MIT
