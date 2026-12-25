#!/usr/bin/env bash
set -euo pipefail
test -x /usr/bin/inkleaf
dpkg-query -W -f='Installed ${Package} ${Version} (${Architecture})\n' inkleaf
test -r /usr/share/applications/inkleaf.desktop
test -r /usr/share/icons/hicolor/256x256/apps/inkleaf.png
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export XDG_CONFIG_HOME="$scratch/config" XDG_CACHE_HOME="$scratch/cache" XDG_DATA_HOME="$scratch/data"
mkdir -p "$XDG_CACHE_HOME"
export GDK_BACKEND=x11 GTK_USE_PORTAL=0 GSETTINGS_BACKEND=memory LIBGL_ALWAYS_SOFTWARE=1
export WEBKIT_DISABLE_COMPOSITING_MODE=1
if [[ ${1:-} == --code-edit-only ]]; then
    rc=0
    for mode in --default --large-text --zoom; do
        timeout 75s /usr/bin/python3 -B "$(dirname "$0")/linux-smoke.py" "$scratch" --code-edit-only "$mode" || rc=$?
    done
    exit "$rc"
fi
timeout 150s /usr/bin/python3 -B "$(dirname "$0")/linux-smoke.py" "$scratch" "$@"
case ${1:-} in --wheel-only|--parity-only|--freeze-only) exit 0;; esac
# Start a WM only after the preceding geometry/drag checks have finished.
# Reuse their existing D-Bus session and display so WebKit's portals stay reachable.
timeout 95s bash -c '
    set -eu
    openbox --sm-disable >"$XDG_CACHE_HOME/inkleaf-wm.log" 2>&1 &
    wm=$!
    trap "kill $wm 2>/dev/null || true" EXIT
    for attempt in $(seq 1 80); do
        xdotool get_desktop >/dev/null 2>&1 && break
        sleep .1
    done
    /usr/bin/python3 -B "$1/linux-fullscreen.py"
' _ "$(dirname "$0")"
