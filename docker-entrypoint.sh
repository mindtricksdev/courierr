#!/bin/sh
# Courierr runs as PUID:PGID (default 1000:1000, like the linuxserver.io images): started as root, it makes /config
# theirs and drops to them. Started as another user (compose `user:`), it simply runs as that user. UMASK (default 022,
# octal like 002 or 0027) sets the permissions of the files it makes, either way.
set -e
UMASK=${UMASK:-022}
if printf '%s' "$UMASK" | grep -Eq '^[0-7]{3,4}$'; then
  umask "$UMASK"
else
  echo "courierr: UMASK=$UMASK isn't an octal mask like 022: 022 is used"
  umask 022
fi
if [ "$(id -u)" = 0 ]; then
  PUID=${PUID:-1000}
  PGID=${PGID:-1000}
  chown -R "$PUID:$PGID" /config 2>/dev/null || echo "courierr: /config can't be given to $PUID:$PGID"
  exec su-exec "$PUID:$PGID" "$@"
fi
exec "$@"
