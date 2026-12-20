#!/bin/sh
# Finder reopens the built bundle without running the normal CLI first.
set -eu
cd -P "$(dirname "$0")/.."
bundle="$PWD/apps/desktop/.electron-runtime/Metis.app"
settings="$bundle.launch.json"

if [ ! -d "$bundle" ] || [ ! -s apps/desktop/dist-electron/main.js ] ||
   [ ! -f "$settings" ] ||
   [ "$(/usr/bin/plutil -extract METIS_REQUIRE_SHARED_SERVICE raw -expect string -o - "$settings")" != 1 ]; then
  echo "Run npm run metis once to prepare the shared-service desktop." >&2
  exit 1
fi

# Match the exact profile Electron will read, even if Finder inherited another home.
METIS_HOME=$(/usr/bin/plutil -extract SYNARA_HOME raw -expect string -o - "$settings")
if [ "${METIS_HOME#/}" = "$METIS_HOME" ] || [ ! -d "$METIS_HOME" ]; then
  echo "The saved desktop workspace is missing or invalid." >&2
  exit 1
fi
export METIS_HOME
command -v node >/dev/null || { echo "Node.js is missing from the launcher PATH." >&2; exit 1; }

# This command handles authentication, concurrent starts and readiness. Never
# launch Electron on a failed preparation or just because a port is listening.
bun scripts/workbench-remote.ts --local --background
exec open "$bundle"
