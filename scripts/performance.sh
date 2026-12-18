#!/usr/bin/env bash
set -euo pipefail

src=$(cd "$(dirname "$0")/.." && pwd)
mode=${1:-native}
archive=${2:-"$src/dist/kara.zip"}
case "$mode" in
    native|kara) ;;
    *) echo "Usage: $0 native|kara [archive]" >&2; exit 2 ;;
esac
run=$(mktemp -d)
trap 'rm -rf -- "$run"' EXIT
mkdir -p "$run"/{data,config,cache,runtime}
chmod 700 "$run/runtime"
if [[ $mode == kara ]]; then
    XDG_DATA_HOME="$run/data" XDG_CACHE_HOME="$run/cache" gnome-extensions install "$archive"
fi
profile=()
if [[ -n ${KARA_PERF_CAPTURE:-} ]]; then
    profile=(--profile "$KARA_PERF_CAPTURE")
fi
result=0
env -u LD_PRELOAD -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS \
    XDG_DATA_HOME="$run/data" XDG_CONFIG_HOME="$run/config" \
    XDG_CACHE_HOME="$run/cache" XDG_RUNTIME_DIR="$run/runtime" \
    GSETTINGS_BACKEND=memory GTK_A11Y=none KARA_PERF_MODE="$mode" \
    KARA_PERF_CLK_TCK="$(getconf CLK_TCK)" \
    timeout "${KARA_PERF_TIMEOUT:-100}s" dbus-run-session -- gnome-shell \
    --headless --wayland --no-x11 --virtual-monitor '1920x1080@60' \
    --wayland-display kara-perf --automation-script "$src/tests/shell-performance.js" "${profile[@]}" \
    >"$run/shell.log" 2>&1 || result=$?
cat "$run/shell.log"
[[ $result == 0 ]]
rg -q '^KARA PERFORMANCE PASSED$' "$run/shell.log"
