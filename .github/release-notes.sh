#!/bin/sh
# Prints a version's release notes: its CHANGELOG.md section and the image to pull. Fails if the section is missing.
# Usage: .github/release-notes.sh 3.1.2
set -eu
v="$1"
image="ghcr.io/mindtricksdev/courierr"
section=$(awk -v h="## [$v]" '
  index($0, h) == 1 { on = 1; next }
  on && (/^## \[/ || /^\[[^]]+\]: /) { exit }
  on { print }
' CHANGELOG.md | sed -e '/./,$!d')
[ -n "$section" ] || { echo "CHANGELOG.md has no section for $v" >&2; exit 1; }
printf '%s\n\n### Image\n\n```sh\ndocker pull %s:%s\n```\n' "$section" "$image" "$v"
if [ "${2:-}" = "--current" ]; then
  major=${v%%.*}; minor=${v#*.}; minor=${minor%%.*}
  printf '\nAlso tagged `%s.%s`, `%s` and `latest`.\n' "$major" "$minor" "$major"
fi
