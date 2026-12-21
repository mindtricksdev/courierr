#!/bin/sh
# Remakes docs/*.png from the demo page (made-up data only) and docs/screenshots/social.html. Needs Docker (for Node)
# and Google Chrome. Run from the repository's root: sh docs/screenshots/shoot.sh
set -e
PORT=8499
docker run -d --rm --name courierr-demo --network host -v "$PWD":/app -w /app node:24-alpine node docs/screenshots/demo.mjs $PORT >/dev/null
trap 'docker stop courierr-demo >/dev/null' EXIT
sleep 2
shot() { google-chrome --headless=new --disable-gpu --no-sandbox --hide-scrollbars --virtual-time-budget=3000 --window-size=1440,900 --screenshot="$1" "$2" 2>/dev/null; }
shot docs/activity-dark.png "http://127.0.0.1:$PORT/activity?theme=dark"
shot docs/library-light.png "http://127.0.0.1:$PORT/library?theme=light"
shot docs/downloads-dark.png "http://127.0.0.1:$PORT/downloads?theme=dark"
shot docs/status-dark.png "http://127.0.0.1:$PORT/system/status?theme=dark"
shot docs/setup-dark.png "http://127.0.0.1:$PORT/setup?theme=dark"
google-chrome --headless=new --disable-gpu --no-sandbox --hide-scrollbars --window-size=1280,640 --screenshot=docs/social-preview.png "file://$PWD/docs/screenshots/social.html" 2>/dev/null
