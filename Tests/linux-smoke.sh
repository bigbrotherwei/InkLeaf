#!/usr/bin/env bash
set -euo pipefail
test -x /usr/bin/inkleaf
dpkg-query -W -f='Installed ${Package} ${Version} (${Architecture})\n' inkleaf
test -r /usr/share/applications/inkleaf.desktop
test -r /usr/share/icons/hicolor/256x256/apps/inkleaf.png
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export XDG_CONFIG_HOME="$scratch/config" XDG_CACHE_HOME="$scratch/cache" XDG_DATA_HOME="$scratch/data"
export GDK_BACKEND=x11 GTK_USE_PORTAL=0 GSETTINGS_BACKEND=memory LIBGL_ALWAYS_SOFTWARE=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
timeout 150s /usr/bin/python3 -B "$(dirname "$0")/linux-smoke.py" "$scratch"
