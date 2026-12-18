#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source_dir=$PWD
test_dir=$(mktemp -d)
trap 'rm -rf -- "$test_dir"' EXIT
mkdir -p "$test_dir"/{data,config,cache,runtime}
chmod 700 "$test_dir/runtime"

make package PACKAGE_DIR="$test_dir"
XDG_DATA_HOME="$test_dir/data" XDG_CACHE_HOME="$test_dir/cache" gnome-extensions install "$test_dir/kara.zip"

if [[ -n ${KARA_COLOR_PICKER_PATH:-} ]]; then
    cp -R "$KARA_COLOR_PICKER_PATH" "$test_dir/data/gnome-shell/extensions/color-picker@tuberry"
fi

if [[ -n ${KARA_APPINDICATOR_PATH:-} ]]; then
    cp -R "$KARA_APPINDICATOR_PATH" "$test_dir/data/gnome-shell/extensions/appindicatorsupport@rgcjonas.gmail.com"
fi

if [[ -n ${KARA_DASH_TO_DOCK_PATH:-} ]]; then
    cp -R "$KARA_DASH_TO_DOCK_PATH" "$test_dir/data/gnome-shell/extensions/dash-to-dock@micxgx.gmail.com"
fi

monitor_args=(--virtual-monitor "${KARA_MONITOR:-1280x800}")
if [[ -n ${KARA_SECOND_MONITOR:-} ]]; then
    monitor_args+=(--virtual-monitor "$KARA_SECOND_MONITOR")
fi

result=0
env -u LD_PRELOAD -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS \
    XDG_DATA_HOME="$test_dir/data" XDG_CONFIG_HOME="$test_dir/config" \
    XDG_CACHE_HOME="$test_dir/cache" XDG_RUNTIME_DIR="$test_dir/runtime" \
    GSETTINGS_BACKEND=memory GTK_A11Y=none timeout 60s dbus-run-session -- gnome-shell \
    --headless --wayland --no-x11 "${monitor_args[@]}" \
    --wayland-display kara-test --automation-script "$source_dir/tests/shell-smoke.js" \
    >"$test_dir/shell.log" 2>&1 || result=$?
cat "$test_dir/shell.log"
[[ $result == 0 ]]
rg -q '^KARA SHELL SMOKE PASSED$' "$test_dir/shell.log"
