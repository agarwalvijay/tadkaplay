#!/usr/bin/env bash
# Runs ON THE SERVER, after the new files have been copied there (see
# .github/workflows/deploy.yml). Tadka Play gets its own Node version; the
# server's default Node, pm2 itself and any other site on it are left alone.
set -euo pipefail
NODE_MAJOR=24
cd "$(dirname "$0")/.."

# nvm isn't loaded in a non-interactive shell, and isn't written for `set -eu`
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
set +eu
. "$NVM_DIR/nvm.sh"
set -eu
echo "server default node: $(node -v)"

# In a subshell, so that `nvm install` switching versions doesn't affect pm2 below.
( set +eu; nvm install "$NODE_MAJOR" >/dev/null ) || { echo "could not install Node $NODE_MAJOR"; exit 1; }
TADKA_NODE="$(set +eu; nvm which "$NODE_MAJOR")"
export TADKA_NODE
[ -x "$TADKA_NODE" ] || { echo "Node $NODE_MAJOR not found"; exit 1; }
echo "Tadka Play node: $("$TADKA_NODE" -v)"

(
  PATH="$(dirname "$TADKA_NODE"):$PATH"
  npm ci --omit=dev
  npm ci --omit=dev --prefix wordcombos
)

pm2 startOrReload ecosystem.config.cjs --update-env

# Prove the running process really uses it (/proc is Linux only).
sleep 2
pid="$(pm2 pid tadkaplay)"
if [ -d /proc ]; then
  running="$(readlink "/proc/$pid/exe")"
  [ "$running" = "$(readlink -f "$TADKA_NODE")" ] || { echo "tadkaplay is running on $running, expected $TADKA_NODE"; exit 1; }
  echo "tadkaplay (pid $pid) is running on $running"
fi
pm2 save
