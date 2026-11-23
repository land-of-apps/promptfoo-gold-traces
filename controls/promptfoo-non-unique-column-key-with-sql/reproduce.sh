#!/usr/bin/env bash
# Rebuilds the appmap-base and appmap-head branches for this case in ./repo and runs
# the gold trace comparison. With RECORD=1 it also installs, re-records and blesses.
set -euo pipefail
cd "$(dirname "$0")"

UPSTREAM="https://github.com/promptfoo/promptfoo"
BASE="3697c4f318d0a7d7a264b76d67dc39416736133a"
HEAD="0f4ae84699f1d3836abde351b34c18e7bb1ec2dd"
GOLD_DIR="gold_traces"          # relative to the repository root
PKG_DIR="."            # where the record command runs

SKILLS="${SKILLS:-$PWD/../../skills}"
if [ ! -d "$SKILLS/appmap-review" ]; then
  git clone --depth 1 https://github.com/getappmap/skills "$SKILLS"
fi
APPMAP="${APPMAP:-$HOME/.appmap/bin/appmap}"
if ! command -v "$APPMAP" >/dev/null 2>&1 && ! command -v appmap >/dev/null 2>&1; then
  echo "AppMap CLI not found. Install the AppMap IDE extension (it installs ~/.appmap/bin/appmap)" >&2
  echo "or put 'appmap' on PATH, then run again." >&2
  exit 1
fi

# The recordings need a build of appmap-node that hooks better-sqlite3.
if [ ! -d appmap-node/.git ]; then
  git clone --depth 1 --branch feat/better-sqlite3-hook https://github.com/getappmap/appmap-node appmap-node
  ( cd appmap-node && corepack enable >/dev/null 2>&1 || true; yarn install && yarn prepack )
fi
if [ ! -d repo/.git ]; then
  git clone --filter=blob:none "$UPSTREAM" repo
fi
cd repo

apply() {  # branch  upstream-sha  files-subdir
  git checkout -q -B "$1" "$2"
  cp -R "../files/$3/." .
  git add -A
  git -c user.name=goldtrace -c user.email=goldtrace@example.invalid commit -q -m "appmap: recording config and gold traces on $3"
}
apply appmap-base "$BASE" base
apply appmap-head "$HEAD" head

if [ "${RECORD:-0}" = "1" ]; then
  # no extra environment needed
  for b in appmap-base appmap-head; do
    git checkout -q "$b"
    ( cd "$PKG_DIR" && npm ci --no-audit --no-fund )
    node "$SKILLS/appmap-gold-traces/assets/manage.mjs" check  --dir "$GOLD_DIR" --record
    node "$SKILLS/appmap-gold-traces/assets/manage.mjs" update --dir "$GOLD_DIR"
    git add -A
    git -c user.name=goldtrace -c user.email=goldtrace@example.invalid commit -q -m "appmap: re-recorded gold traces on $b" || true
  done
fi

git checkout -q appmap-head
node "$SKILLS/appmap-review/assets/review.mjs" compare --base appmap-base --head appmap-head --dir "$GOLD_DIR"
echo
echo "Interpret the compare output with skills/appmap-review/SKILL.md. The review that was written from it is ../REVIEW.md."
