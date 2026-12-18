// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {getAppFavorites} from 'resource:///org/gnome/shell/ui/appFavorites.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {MOTION} from '../animation/spring.js';
import {bindReveal} from '../ui/surfaceReveal.js';
import {bindDockGridFade} from '../ui/dockGridFade.js';
import {bindDrawerScroll} from './dockDrawerScroll.js';

const COLUMNS = 6;
const ROWS = 3;
const CELL_WIDTH = 82;
const CELL_HEIGHT = 76;
const PADDING = 8;

export function bindDockDrawer(resources, shell, settings, monitor, host, dash, controls, setDockLift, onClosed) {
    const overview = shell.overview;
    const state = controls?._stateAdjustment;
    const search = controls?.searchController;
    const button = dash.showAppsButton;
    if (!controls?.appDisplay || !search || !state || typeof state.ease !== 'function' ||
        ['gestureBegin', 'gestureProgress', 'gestureEnd'].some(name => typeof controls[name] !== 'function'))
        return null;

    const panel = new St.Widget({
        name: 'kara-dock-app-panel',
        style_class: 'kara-dock-app-panel',
        layout_manager: new Clutter.FixedLayout(),
        clip_to_allocation: true,
        visible: false,
    });
    const viewport = new St.ScrollView({
        name: 'kara-dock-app-drawer',
        style_class: 'kara-dock-app-drawer',
        accessible_name: _('All Applications'),
        hscrollbar_policy: St.PolicyType.NEVER,
        vscrollbar_policy: St.PolicyType.EXTERNAL,
        enable_mouse_scrolling: false,
        clip_to_allocation: true,
        reactive: true,
    });
    const grid = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL});
    viewport.set_child(grid);
    panel.add_child(viewport);
    host.insert_child_below(panel, host.get_first_child());
    resources.add(() => panel.destroy());
    const stopScroll = bindDrawerScroll(resources, shell, settings, viewport, grid);
    const refreshFade = bindDockGridFade(resources, viewport, grid, () => shell.scale, PADDING);

    let shoulderInset = 0;
    let expandedSize = {width: 0, height: 0};
    const reveal = bindReveal(resources, shell, settings, panel, panel, () => monitor, {
        fromBottom: true,
        drawSurface: false,
        getShoulderInset: () => shoulderInset,
        contentActor: viewport,
        getExpandedSize: () => expandedSize,
        getCollapsedSize: () => ({width: host.width, height: host.height}),
        onContour: contour => {
            const lift = Math.max(0, (contour?.height ?? 0) - host.height);
            setDockLift(lift, !!contour);
            viewport.translation_y = contour ? Math.max(0, contour.y) : 0;
        },
    });
    const appSystem = Shell.AppSystem.get_default();
    const favorites = getAppFavorites();
    const {APP_GRID, WINDOW_PICKER, HIDDEN} = ControlsState;
    let columns = 0;
    let dirty = true;
    let requested = false;
    let routing = false;
    let gesture = false;
    const enabled = () => settings.get_boolean('dock-app-drawer') &&
        !settings.get_boolean('disable-application-grid');

    const laters = global.compositor.get_laters();
    const tiles = new Map();
    let hoverLater = 0;
    let hoveredTile = null;

    function setHovered(tile) {
        if (tile === hoveredTile)
            return;
        hoveredTile?.remove_style_pseudo_class('kara-pointer-hover');
        hoveredTile = tile;
        hoveredTile?.add_style_pseudo_class('kara-pointer-hover');
    }

    function clearHover() {
        if (hoverLater) {
            laters.remove(hoverLater);
            hoverLater = 0;
        }
        setHovered(null);
    }

    // Scrolling can move several tiles under a stationary pointer without an
    // enter/leave pair for each tile. Pick once after the frame's changes.
    function queueHover() {
        if (!requested || !viewport.mapped) {
            clearHover();
            return;
        }
        if (hoverLater)
            return;
        hoverLater = laters.add(Meta.LaterType.IDLE, () => {
            hoverLater = 0;
            const [x, y] = shell.pointerPosition;
            const [ok, localX, localY] = viewport.transform_stage_point(x, y);
            let tile = null;
            if (ok && localX >= 0 && localX < viewport.width && localY >= 0 && localY < viewport.height) {
                for (let actor = shell.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                    actor && actor !== viewport; actor = actor.get_parent()) {
                    if (tiles.has(actor)) {
                        tile = actor;
                        break;
                    }
                }
            }
            setHovered(tile);
            return false;
        });
    }

    resources.add(() => tiles.clear());
    resources.add(clearHover);
    resources.connect(global.backend.get_cursor_tracker(), 'position-invalidated', queueHover);
    resources.connect(viewport.vadjustment, 'notify::value', queueHover);
    resources.connect(grid, 'notify::translation-y', queueHover);
    for (const property of ['mapped', 'allocation', 'translation-y', 'child-transform'])
        resources.connect(viewport, `notify::${property}`, queueHover);

    function resize(actor, width, height, x, y) {
        if (actor.width !== width || actor.height !== height)
            actor.set_size(width, height);
        if (actor.x !== x || actor.y !== y)
            actor.set_position(x, y);
    }

    function rebuildGrid() {
        clearHover();
        stopScroll();
        // Tile actors are replaced when favorites or the column count change.
        // Match by desktop ID because localized names can be identical.
        const focusedId = tiles.get(shell.stage.get_key_focus());
        tiles.clear();
        grid.destroy_all_children();
        let restoreFocus;
        const apps = appSystem.get_installed()
            .filter(info => info.should_show() && !favorites.isFavorite(info.get_id()))
            .map(info => ({id: info.get_id(), name: info.get_display_name(), info}))
            .sort((a, b) => a.name.localeCompare(b.name));
        let row;
        for (const [i, {id, name, info}] of apps.entries()) {
            if (i % columns === 0) {
                row = new St.BoxLayout();
                grid.add_child(row);
            }
            const icon = new St.Icon({gicon: info.get_icon(), icon_size: 56});
            const tile = new St.Button({style_class: 'kara-dock-app',
                child: icon, can_focus: requested, reactive: requested,
                track_hover: false, accessible_name: name});
            tiles.set(tile, id);
            if (id === focusedId)
                restoreFocus = tile;
            tile.connect('clicked', () => {
                const app = appSystem.lookup_app(id);
                if (app) {
                    app.activate();
                    overview.hide();
                }
            });
            row.add_child(tile);
        }
        if (requested && focusedId)
            (restoreFocus ?? grid.get_first_child()?.get_first_child() ?? overview.searchEntry)?.grab_key_focus();
    }

    function layout() {
        if (!panel.visible)
            return;
        const scale = shell.scale;
        const count = Math.max(1, Math.min(COLUMNS, Math.floor((monitor.width / scale - 2 * PADDING) / CELL_WIDTH)));
        const availableHeight = monitor.height - shell.panelRect.height;
        const rows = Math.max(1, Math.min(ROWS, Math.floor(
            ((availableHeight - host.height) / scale - 2 * PADDING) / CELL_HEIGHT)));
        const gridWidth = (count * CELL_WIDTH + 2 * PADDING) * scale;
        const height = (rows * CELL_HEIGHT + 2 * PADDING) * scale;
        const bodyWidth = Math.min(monitor.width, Math.max(gridWidth, host.width + 2 * PADDING * scale));
        shoulderInset = Math.min(settings.get_int('outer-radius') * scale,
            Math.floor((monitor.width - bodyWidth) / 2));
        expandedSize = {width: bodyWidth, height: host.height + height};
        // Give the contour room to overshoot without scaling or relaying out the grid.
        const width = Math.min(monitor.width, Math.ceil(bodyWidth * MOTION.renderRoom) + 2 * shoulderInset);
        const renderHeight = Math.max(expandedSize.height,
            Math.min(availableHeight, Math.ceil(expandedSize.height * MOTION.renderRoom)));
        resize(panel, width, renderHeight,
            Math.round((host.width - width) / 2), host.height - renderHeight);
        resize(viewport, gridWidth, height, Math.round((width - gridWidth) / 2), host.height);
        if (dirty || count !== columns) {
            columns = count;
            dirty = false;
            rebuildGrid();
        }
        refreshFade();
        reveal.refresh();
        queueHover();
    }

    function setInput(active) {
        viewport.reactive = active;
        if (!active)
            clearHover();
        for (const tile of tiles.keys()) {
            tile.reactive = active;
            tile.can_focus = active;
        }
    }

    function setOpen(open) {
        open &&= enabled() && overview.visible && !overview.closing && !search.searchActive;
        if (requested === open)
            return;
        requested = open;
        const wasRouting = routing;
        routing = true;
        try {
            button.checked = open;
        } finally {
            routing = wasRouting;
        }
        if (open) {
            const fresh = !panel.visible;
            panel.show();
            layout();
            setInput(true);
            if (fresh)
                viewport.vadjustment.value = 0;
            reveal.move(true);
        } else {
            const focus = shell.stage.get_key_focus();
            if (focus && viewport.contains(focus))
                overview.searchEntry?.grab_key_focus();
            setInput(false);
            reveal.move(false, {onComplete: () => {
                stopScroll();
                panel.hide();
                reveal.reset();
                onClosed();
            }});
        }
    }

    resources.connect(settings, 'changed::outer-radius', layout);
    const refreshApps = () => {
        dirty = true;
        layout();
    };
    resources.connect(appSystem, 'installed-changed', refreshApps);
    resources.connect(favorites, 'changed', refreshApps);
    resources.connect(overview, 'hiding', () => setOpen(false));
    resources.connect(search, 'notify::search-active', () => {
        if (search.searchActive)
            setOpen(false);
    });
    for (const key of ['dock-app-drawer', 'disable-application-grid'])
        resources.connect(settings, `changed::${key}`, () => {
            if (!enabled()) {
                setOpen(false);
                return;
            }
            if (overview.visible && !overview.closing &&
                (state.value > WINDOW_PICKER || controls.appDisplay.visible)) {
                state.remove_transition('value');
                state.value = WINDOW_PICKER;
                controls.appDisplay.hide();
                button.checked = false;
            }
        });
    resources.connect(button, 'notify::checked', () => {
        if (!routing && enabled() && overview.visible)
            setOpen(button.checked);
    });
    const toggled = controls._onShowAppsButtonToggled;
    resources.replace(controls, '_onShowAppsButtonToggled', function () {
        if (!routing && !enabled())
            return toggled.call(this);
        return undefined;
    });
    const filter = Clutter.Event.add_filter(shell.stage, event => {
        if (requested && event.type() === Clutter.EventType.KEY_PRESS &&
            event.get_key_symbol() === Clutter.KEY_Escape) {
            setOpen(false);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    resources.add(() => Clutter.Event.remove_filter(filter));

    const show = overview.show;
    resources.replace(overview, 'show', function (target, ...args) {
        if (!enabled() || target !== APP_GRID)
            return show.call(this, target, ...args);
        const result = show.call(this, WINDOW_PICKER, ...args);
        setOpen(true);
        return result;
    });
    const ease = state.ease;
    resources.replace(state, 'ease', function (target, ...args) {
        if (enabled() && target === APP_GRID) {
            if (!routing)
                setOpen(true);
            target = WINDOW_PICKER;
        }
        return ease.call(this, target, ...args);
    });
    const begin = controls.gestureBegin;
    resources.replace(controls, 'gestureBegin', function (tracker) {
        gesture = enabled() || settings.get_boolean('disable-application-grid');
        if (!gesture)
            return begin.call(this, tracker);
        return begin.call(this, {
            confirmSwipe(distance, points, progress, cancel) {
                // When the drawer is open, a downward swipe stops at the window picker.
                // This lets the drawer finish closing before the user leaves Overview.
                const stops = requested ? points.filter(point => point >= WINDOW_PICKER)
                    : enabled() ? points : points.filter(point => point <= WINDOW_PICKER);
                tracker.confirmSwipe(distance, stops, requested ? APP_GRID : progress,
                    requested ? APP_GRID : Math.min(cancel, stops.at(-1)));
            },
        });
    });
    const progress = controls.gestureProgress;
    resources.replace(controls, 'gestureProgress', function (value) {
        if (!gesture)
            return progress.call(this, value);
        return progress.call(this, requested ? WINDOW_PICKER : Math.min(value, WINDOW_PICKER));
    });
    const end = controls.gestureEnd;
    resources.replace(controls, 'gestureEnd', function (target, ...args) {
        if (!gesture)
            return end.call(this, target, ...args);
        gesture = false;
        routing = true;
        try {
            const result = end.call(this, target === HIDDEN ? HIDDEN : WINDOW_PICKER, ...args);
            setOpen(target === APP_GRID);
            return result;
        } finally {
            routing = false;
        }
    });
    resources.add(() => {
        if (requested) {
            requested = false;
            button.checked = false;
        }
    });
    return {
        layout,
        get closing() {
            return reveal.closing;
        },
        dismiss() {
            setOpen(false);
            reveal.finishClosing();
        },
    };
}
