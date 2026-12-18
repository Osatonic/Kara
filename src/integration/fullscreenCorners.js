// SPDX-License-Identifier: GPL-3.0-or-later
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import {Workspace} from 'resource:///org/gnome/shell/ui/workspace.js';
import {WindowPreview} from 'resource:///org/gnome/shell/ui/windowPreview.js';

import {Lifecycle} from '../core/lifecycle.js';
import {displayCornerGeometry} from '../geometry/corner.js';
import {WorkspaceCornerMask} from '../ui/workspaceCornerMask.js';

const normalize = id => id.toLowerCase().replace(/\.desktop$/, '');
const mediaPlayers = new Set([
    'vlc', 'org.videolan.vlc', 'mpv', 'io.mpv.mpv', 'celluloid', 'io.github.celluloid_player.celluloid',
    'totem', 'org.gnome.totem', 'showtime', 'org.gnome.showtime', 'haruna', 'org.kde.haruna',
    'kodi', 'tv.kodi.kodi', 'jellyfinmediaplayer', 'com.github.iwalton3.jellyfin-media-player',
    'plex', 'tv.plex.plexdesktop',
]);

function canRound(window, options) {
    if (!options.fullscreenCorners ||
        window.get_window_type() !== Meta.WindowType.NORMAL)
        return false;
    const app = Shell.WindowTracker.get_default().get_window_app(window);
    const ids = [app?.get_id(), window.get_gtk_application_id(), window.get_wm_class(),
        window.get_wm_class_instance()].filter(Boolean).map(normalize);
    const categories = new Set(app?.get_app_info()?.get_categories()?.split(';') ?? []);
    return !categories.has('Game') &&
        !(categories.has('Player') && (categories.has('Video') || categories.has('AudioVideo'))) &&
        !ids.some(id => options.fullscreenCornerExceptions.has(id) || mediaPlayers.has(id) ||
            /^steam_app_\d+$/.test(id) || id === 'gamescope');
}

export function fullscreenExceptionSet(ids) {
    return new Set(ids.map(id => normalize(id.trim())).filter(Boolean));
}

export function roundedFullscreenMonitors(shell, options) {
    const result = new Set();
    if (!options.fullscreenCorners || shell.session.isLocked || shell.session.isGreeter)
        return result;
    const pending = new Set(shell.layout.monitors.filter(monitor =>
        shell.display.get_monitor_in_fullscreen(monitor.index)).map(monitor => monitor.index));
    if (!pending.size)
        return result;

    const workspace = global.workspace_manager.get_active_workspace();
    const windows = global.get_window_actors().map(actor => actor.meta_window).filter(window =>
        window?.is_fullscreen() && window.showing_on_its_workspace() &&
        window.located_on_workspace(workspace) && pending.has(window.get_monitor()));
    for (const window of shell.display.sort_windows_by_stacking(windows).reverse()) {
        const index = window.get_monitor();
        if (pending.delete(index) && canRound(window, options))
            result.add(index);
    }
    return result;
}

export function styleFullscreenPreviews(resources, shell) {
    const bindings = new Map();
    let options = null;
    let geometryKey = null;
    const bind = preview => {
        if (bindings.has(preview))
            return;
        const window = preview.metaWindow;
        const source = window?.get_compositor_private();
        const clone = source && preview.window_container?.get_children().find(actor =>
            actor.get_source?.() === source);
        if (!clone)
            return;

        const lifetime = new Lifecycle();
        let mask = null;
        let attached = false;
        const clear = () => {
            if (attached && mask.get_actor() === clone)
                clone.remove_effect(mask);
            attached = false;
        };
        const sync = () => {
            const monitor = shell.layout.monitors[window.get_monitor()];
            const fullscreen = window.is_fullscreen();
            if (!options || shell.session.isLocked || shell.session.isGreeter ||
                !monitor || !clone.has_allocation() || (!fullscreen && !window.is_maximized()) ||
                !canRound(window, options)) {
                clear();
                return;
            }
            const {top, bottom} = displayCornerGeometry(shell, monitor, options, fullscreen);
            const [width, height] = clone.get_size();
            const buffer = window.get_buffer_rect();
            if ((!top && !bottom) || width <= 0 || height <= 0 ||
                buffer.width <= 0 || buffer.height <= 0) {
                clear();
                return;
            }
            if (!attached) {
                mask ??= new WorkspaceCornerMask();
                clone.add_effect_with_name('kara-fullscreen-window-corners', mask);
                attached = true;
            }
            const frame = window.get_frame_rect();
            const scaleX = width / buffer.width;
            const scaleY = height / buffer.height;
            const scale = Math.min(scaleX, scaleY);
            mask.update(width, height, top * scale, bottom * scale, [
                (frame.x - buffer.x) * scaleX, (frame.y - buffer.y) * scaleY,
                frame.width * scaleX, frame.height * scaleY,
            ]);
        };
        bindings.set(preview, {lifetime, sync});
        lifetime.add(clear);
        lifetime.connect(clone, 'notify::allocation', sync);
        lifetime.connect(window, 'notify::fullscreen', sync);
        lifetime.connect(window, 'notify::maximized-horizontally', sync);
        lifetime.connect(window, 'notify::maximized-vertically', sync);
        lifetime.connect(clone, 'destroy', () => {
            bindings.delete(preview);
            lifetime.clear();
        });
        sync();
    };

    resources.add(() => {
        for (const {lifetime} of bindings.values())
            lifetime.clear();
        bindings.clear();
    });
    const nativeAdd = Workspace.prototype._addWindowClone;
    if (typeof nativeAdd === 'function')
        resources.replace(Workspace.prototype, '_addWindowClone', function (...args) {
            const preview = nativeAdd.apply(this, args);
            if (preview instanceof WindowPreview)
                bind(preview);
            return preview;
        });
    const visit = actor => {
        if (actor instanceof WindowPreview)
            bind(actor);
        else
            actor.get_children().forEach(visit);
    };
    if (shell.overview.visible)
        visit(shell.layout.overviewGroup);
    return next => {
        // Controller refreshes also run during menu relayout. Only resync every
        // preview when global corner inputs actually changed.
        const key = JSON.stringify([
            next.fullscreenCorners, next.topCorners, next.bottomCorners,
            next.outerRadius, [...next.fullscreenCornerExceptions],
            shell.session.isLocked, shell.session.isGreeter, shell.scale,
            shell.layout.monitors.map(monitor => [
                monitor.index, monitor.x, monitor.y, monitor.width, monitor.height,
                shell.display.get_monitor_in_fullscreen(monitor.index),
                displayCornerGeometry(shell, monitor, next),
            ]),
        ]);
        options = next;
        if (key === geometryKey)
            return;
        geometryKey = key;
        for (const {sync} of bindings.values())
            sync();
    };
}
