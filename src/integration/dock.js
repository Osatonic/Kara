// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';
import {Dash} from 'resource:///org/gnome/shell/ui/dash.js';
import {removeDragMonitor} from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Lifecycle} from '../core/lifecycle.js';
import {dockIntent, dockPickBands, dockRect} from '../geometry/dock.js';
import {animationsEnabled, bindReveal} from '../ui/surfaceReveal.js';
import {bindDockItems} from './dockItems.js';
import {bindDockDrawer} from './dockDrawer.js';
import {reserveOverviewDock} from './dockOverview.js';

const LEAVE_DELAY = 300;
const OTHER_DOCKS = [
    'dash-to-dock@micxgx.gmail.com',
    'ubuntu-dock@ubuntu.com',
    'dash-to-panel@jderose9.github.com',
];

const DockRoot = GObject.registerClass(
class KaraDockRoot extends Clutter.Actor {
    setPickContour(contour) {
        const key = contour && Object.values(contour).join(',');
        if (key === this._pickKey)
            return;
        this._pickKey = key;
        this._pickBands = contour ? dockPickBands(contour).map(
            bounds => new Clutter.ActorBox(bounds)) : [];
    }

    containsPointer([x, y]) {
        if (!this.mapped || !this._pickBands?.length)
            return false;
        const [ok, localX, localY] = this.transform_stage_point(x, y);
        return ok && this._pickBands.some(band => localX >= band.x1 && localX < band.x2 &&
            localY >= band.y1 && localY < band.y2);
    }

    vfunc_pick(context) {
        const child = this.get_first_child();
        for (const band of this._pickBands ?? []) {
            context.push_clip(band);
            try {
                child?.pick(context);
            } finally {
                context.pop_clip();
            }
        }
    }
});

export function styleDock(resources, shell, settings) {
    const overview = shell.overview;
    const tracker = global.backend.get_cursor_tracker();
    if (!tracker || typeof Clutter.PickContext?.prototype.push_clip !== 'function' ||
        typeof overview.showApps !== 'function' ||
        ['setMaxSize', '_redisplay', '_queueRedisplay', '_itemMenuStateChanged']
            .some(method => typeof Dash.prototype[method] !== 'function'))
        return;

    resources.bindFeature(settings, 'desktop-dock-enabled', feature => {
        const docks = new Map();
        const focus = new Lifecycle();
        let refreshId = 0;
        let window = null;
        let windowFrame = null;
        const smartHideKey = 'dock-smart-hide';
        let smartHide = settings.get_boolean(smartHideKey);
        const clear = lifetime => {
            for (const error of lifetime.clear())
                console.error('[Kara] Could not restore the desktop dock', error);
        };
        const fullscreen = monitor => shell.display.get_monitor_in_fullscreen(monitor.index);
        function update() {
            if (!docks.size)
                return;
            const pointer = shell.pointerPosition;
            for (const dock of docks.values())
                dock.update(pointer, windowFrame);
        }

        function updateWindowGeometry() {
            windowFrame = window && !window.minimized &&
                window.located_on_workspace(global.workspace_manager.get_active_workspace())
                ? window.get_frame_rect() : null;
            update();
        }

        function queueRefresh() {
            if (refreshId)
                return;
            refreshId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT_IDLE, () => {
                refreshId = 0;
                for (const dock of docks.values())
                    dock.measure();
                update();
            });
        }

        function followWindow() {
            const next = smartHide ? shell.display.focus_window : null;
            if (next === window) {
                updateWindowGeometry();
                return;
            }
            clear(focus);
            window = next;
            if (window) {
                for (const signal of ['position-changed', 'size-changed', 'notify::minimized'])
                    focus.connect(window, signal, updateWindowGeometry);
                focus.connect(window, 'unmanaged', () => {
                    clear(focus);
                    window = null;
                    updateWindowGeometry();
                });
            }
            updateWindowGeometry();
        }

        function bindMonitor(lifetime, monitor, sharedDash = null) {
            // The input actor and contour share a parent throughout the transition.
            const host = new Clutter.Actor({name: 'kara-dock-host',
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.END,
                layout_manager: new Clutter.FixedLayout()});
            const root = new DockRoot({name: 'kara-desktop-dock',
                visible: false, layout_manager: new Clutter.BinLayout()});
            host.add_child(root);
            shell.layout.addTopChrome(host);
            lifetime.add(() => host.destroy());

            const dash = sharedDash ?? new Dash();
            const stock = {style: dash.style, reactive: dash.reactive, align: dash.x_align,
                width: dash._maxWidth, height: dash._maxHeight, apps: dash._showAppsIcon.visible};
            const slot = sharedDash ? reserveOverviewDock(lifetime, overview, dash, host) : null;
            if (!sharedDash)
                Main.ctrlAltTabManager.removeGroup(dash);

            const base = stock.style ? stock.style.trimEnd().replace(/;?$/, ';') : '';
            const dockStyle = `${base} padding: 10px;`;
            dash.style = dockStyle;
            dash.add_style_class_name('kara-dock');
            dash.reactive = false;
            dash.x_align = Clutter.ActorAlign.CENTER;
            lifetime.add(() => {
                dash.remove_style_class_name('kara-dock');
                if (sharedDash) {
                    if (dash.style === dockStyle)
                        dash.style = stock.style;
                    if (!dash.reactive)
                        dash.reactive = stock.reactive;
                    if (dash.x_align === Clutter.ActorAlign.CENTER)
                        dash.x_align = stock.align;
                    dash._showAppsIcon.visible = stock.apps;
                    dash.setMaxSize(stock.width, stock.height);
                }
            });

            const widthLimit = () => Math.max(1, monitor.width -
                2 * Math.max(8, settings.get_int('outer-radius')) * shell.scale);
            const heightLimit = () => {
                const available = slot
                    ? Math.floor((monitor.height - shell.panelRect.height) * 0.16)
                    : monitor.height;
                return Math.max(1, Math.min((settings.get_int('dock-icon-size') + 32) * shell.scale, available));
            };

            let drawerLift = 0;
            let drawerContour = false;
            const reveal = bindReveal(lifetime, shell, settings, root, dash, () => monitor,
                {
                    fromBottom: true,
                    surfaceName: 'kara-dock-surface',
                    getEdgePosition: () => monitor.y + monitor.height - drawerLift,
                    shouldDrawSurface: () => !drawerContour,
                    onContour: contour => root.setPickContour(contour &&
                        {...contour, y: contour.y + dash.translation_y}),
                });
            const drawer = slot ? bindDockDrawer(lifetime, shell, settings, monitor, host,
                dash, slot.get_parent(), (lift, hasContour) => {
                    if (drawerLift === lift && drawerContour === hasContour)
                        return;
                    drawerLift = lift;
                    drawerContour = hasContour;
                    root.translation_y = -lift;
                    reveal.refresh();
                }, queueRefresh) : null;
            if (drawer)
                lifetime.connect(dash, 'notify::allocation', drawer.layout);
            let rect = dockRect(monitor, 0, 0);
            let leaveId = 0;
            let manual = false;
            let drag = null;
            let menuItem = null;
            let syncing = false;
            const items = () => [...dash._box.get_children(), dash._showAppsIcon];
            function closeMenus() {
                for (const item of items())
                    item.child?._menu?.close({animate: false});
            }
            function cancelDrag() {
                const draggable = drag?._draggable;
                drag = null;
                if (draggable?._dragActor && draggable._dragCancellable)
                    draggable._dragActor.destroy();
                if (dash._dragMonitor) {
                    removeDragMonitor(dash._dragMonitor);
                    dash._dragMonitor = null;
                }
            }
            function clearLabels() {
                for (const key of ['_showLabelTimeoutId', '_resetHoverTimeoutId']) {
                    if (dash[key])
                        GLib.Source.remove(dash[key]);
                    dash[key] = 0;
                }
                dash._labelShowing = false;
                for (const {label} of items()) {
                    label?.remove_all_transitions();
                    label?.hide();
                }
            }
            if (typeof dash._syncLabel === 'function') {
                const syncLabel = dash._syncLabel;
                lifetime.replace(dash, '_syncLabel', function (item, ...args) {
                    if (item === dash._showAppsIcon || settings.get_boolean('dock-show-app-labels'))
                        return syncLabel.call(this, item, ...args);
                    return undefined;
                });
                lifetime.connect(settings, 'changed::dock-show-app-labels', () => {
                    if (!settings.get_boolean('dock-show-app-labels'))
                        clearLabels();
                });
            }
            function clearLeave() {
                if (leaveId)
                    GLib.Source.remove(leaveId);
                leaveId = 0;
            }
            function withdraw() {
                clearLeave();
                manual = false;
                cancelDrag();
                closeMenus();
                const keyFocus = shell.stage.get_key_focus();
                if (keyFocus && dash.contains(keyFocus))
                    shell.stage.set_key_focus(null);
                clearLabels();
                finishItems();
                reveal.reset();
                root.hide();
            }

            function anchorOverview() {
                if (host.get_parent() !== slot || !slot.has_allocation())
                    return;
                const [, top] = slot.get_transformed_position();
                const [, height] = slot.get_transformed_size();
                const offset = monitor.y + monitor.height - top - height;
                if (Math.abs(host.translation_y - offset) > 0.01)
                    host.translation_y = offset;
                reveal.refresh();
                drawer?.layout();
            }

            function moveHost(toOverview) {
                if (!slot || (host.get_parent() === slot) === toOverview)
                    return;
                clearLeave();
                manual = false;
                clearLabels();
                if (toOverview) {
                    shell.layout.removeChrome(host);
                    host.fixed_position_set = false;
                    slot.add_child(host);
                    anchorOverview();
                } else {
                    slot.remove_child(host);
                    host.translation_y = 0;
                    host.set_position(rect.x, rect.y);
                    shell.layout.addTopChrome(host);
                }
                reveal.refresh();
            }

            function measure() {
                if (drag)
                    return;
                const maxWidth = widthLimit();
                const maxHeight = heightLimit();
                dash._showAppsIcon.visible = settings.get_boolean('dock-show-applications') &&
                    !settings.get_boolean('disable-application-grid');
                dash.setMaxSize(maxWidth, maxHeight);
                const width = Math.min(maxWidth, dash.get_preferred_width(-1)[1]);
                const height = Math.min(maxHeight, dash.get_preferred_height(width)[1]);
                const next = dockRect(monitor, width, height);
                if (next.x !== rect.x || next.y !== rect.y ||
                    next.width !== rect.width || next.height !== rect.height) {
                    rect = next;
                    if (host.get_parent() !== slot)
                        host.set_position(rect.x, rect.y);
                    host.set_size(rect.width, rect.height);
                    root.set_size(rect.width, rect.height);
                }
                drawer?.layout();
            }

            function setShown(shown) {
                if (shown) {
                    if (!root.visible)
                        root.show();
                    if (!reveal.open)
                        reveal.move(true);
                } else if (reveal.open) {
                    clearLabels();
                    reveal.move(false, {onComplete: () => {
                        root.hide();
                        reveal.reset();
                    }});
                }
            }
            function sync(pointer, focusedFrame) {
                if (syncing)
                    return;
                syncing = true;
                try {
                    const inOverview = !!slot && overview.visible;
                    moveHost(inOverview);
                    if (shell.session.isLocked || shell.session.isGreeter ||
                        (!inOverview && (overview.visible || fullscreen(monitor)))) {
                        drawer?.dismiss();
                        if (root.visible)
                            withdraw();
                        return;
                    }
                    if (inOverview || drawer?.closing) {
                        clearLeave();
                        setShown(true);
                        return;
                    }

                    const keyFocus = shell.stage.get_key_focus();
                    const held = !!drag || !!(menuItem && dash.contains(menuItem)) ||
                        !!(keyFocus && dash.contains(keyFocus));
                    const [x, y] = pointer;
                    const hovered = x >= rect.x && x < rect.x + rect.width &&
                        y >= rect.y && y < rect.y + rect.height && root.containsPointer(pointer);
                    const intent = dockIntent({monitor, rect, pointer, window: focusedFrame,
                        held, hovered, blocked: false, smartHide});
                    if (intent !== 'hide') {
                        clearLeave();
                        manual = intent === 'hold';
                        setShown(true);
                    } else if (manual) {
                        if (!leaveId) {
                            leaveId = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, LEAVE_DELAY, () => {
                                leaveId = 0;
                                manual = false;
                                sync(shell.pointerPosition, windowFrame);
                            });
                        }
                    } else {
                        setShown(false);
                    }
                } finally {
                    syncing = false;
                }
            }

            const finishItems = bindDockItems(lifetime, dash, () =>
                root.mapped && reveal.open && !drag && animationsEnabled(settings, shell), queueRefresh,
            () => shell.scale);
            const syncItemMotion = () => {
                if (!animationsEnabled(settings, shell))
                    finishItems();
            };
            lifetime.connect(settings, 'changed::animation-enabled', syncItemMotion);
            lifetime.connect(shell.motion, 'notify::enable-animations', syncItemMotion);
            lifetime.connect(shell.motion, 'notify::reduced-motion', syncItemMotion);
            const menuChanged = dash._itemMenuStateChanged;
            lifetime.replace(dash, '_itemMenuStateChanged', (item, opened) => {
                menuChanged.call(dash, item, opened);
                menuItem = opened ? item : null;
                queueRefresh();
            });
            lifetime.connect(dash.showAppsButton, 'clicked', () => {
                if (!overview.visible) {
                    if (!sharedDash)
                        dash.showAppsButton.checked = false;
                    overview.showApps();
                }
            });
            lifetime.connect(overview, 'item-drag-begin', (_, source) => {
                if (source instanceof Clutter.Actor && dash.contains(source))
                    drag = source;
            });
            const endDrag = () => {
                if (drag) {
                    drag = null;
                    queueRefresh();
                }
            };
            lifetime.connect(overview, 'item-drag-end', endDrag);
            lifetime.connect(overview, 'item-drag-cancelled', endDrag);
            const labels = new Map();
            function bindLabel(item) {
                const label = item?.label;
                if (!label || labels.has(item))
                    return;
                const signals = new Lifecycle();
                labels.set(item, signals);
                label.add_style_class_name('kara-dock-label');
                const resize = () => {
                    const limit = Math.max(1, Math.min(320 * shell.scale, monitor.width - 24 * shell.scale));
                    label.set_width(-1);
                    if (label.get_preferred_width(-1)[1] > limit)
                        label.set_width(limit);
                };
                signals.connect(label, 'notify::text', resize);
                signals.connect(shell.context, 'changed', resize);
                signals.add(() => {
                    label.set_width(-1);
                    label.remove_style_class_name('kara-dock-label');
                });
                signals.connect(label, 'destroy', () => {
                    labels.delete(item);
                    clear(signals);
                });
                resize();
            }
            for (const item of items())
                bindLabel(item);
            lifetime.add(() => {
                for (const signals of labels.values())
                    clear(signals);
                labels.clear();
            });
            lifetime.connect(dash._box, 'child-added', (_, item) => {
                bindLabel(item);
                queueRefresh();
            });
            lifetime.connect(dash._box, 'child-removed', (_, item) => {
                const signals = labels.get(item);
                if (signals) {
                    labels.delete(item);
                    clear(signals);
                }
                queueRefresh();
            });
            lifetime.connect(dash, 'icon-size-changed', queueRefresh);
            lifetime.add(withdraw);
            dash.get_parent()?.remove_child(dash);
            root.add_child(dash);
            root.set_position(0, 0);
            if (slot)
                lifetime.connect(slot, 'notify::allocation', anchorOverview);
            measure();
            return {lifetime, measure, update: sync};
        }

        function clearDocks() {
            const previous = [...docks.values()];
            docks.clear();
            for (const {lifetime} of previous)
                clear(lifetime);
        }

        function rebuild() {
            clearDocks();
            if (OTHER_DOCKS.some(uuid => Main.extensionManager.lookup(uuid)?.state ===
                ExtensionState.ACTIVE) || !(overview.dash instanceof Dash))
                return;
            for (const monitor of shell.layout.monitors) {
                const lifetime = new Lifecycle();
                try {
                    const dash = monitor.index === shell.monitor?.index ? overview.dash : null;
                    docks.set(monitor.index, bindMonitor(lifetime, monitor, dash));
                } catch (error) {
                    clear(lifetime);
                    console.error('[Kara] Could not attach the desktop dock', error);
                }
            }
            update();
        }

        feature.add(() => {
            clear(focus);
            clearDocks();
            if (refreshId)
                GLib.Source.remove(refreshId);
        });
        feature.connect(tracker, 'position-invalidated', update);
        feature.connect(shell.stage, 'notify::key-focus', update);
        feature.connect(shell.display, 'notify::focus-window', followWindow);
        feature.connect(shell.display, 'in-fullscreen-changed', update);
        feature.connect(global.workspace_manager, 'active-workspace-changed', followWindow);
        feature.connect(shell.layout, 'monitors-changed', rebuild);
        feature.connect(overview, 'showing', update);
        feature.connect(overview, 'hidden', update);
        feature.connect(shell.session, 'updated', update);
        feature.connect(shell.context, 'changed', queueRefresh);
        feature.connect(settings, 'changed::inner-radius', queueRefresh);
        feature.connect(settings, 'changed::outer-radius', queueRefresh);
        feature.connect(settings, 'changed::dock-icon-size', queueRefresh);
        feature.connect(settings, 'changed::dock-show-applications', queueRefresh);
        feature.connect(settings, 'changed::disable-application-grid', queueRefresh);
        feature.connect(settings, `changed::${smartHideKey}`, () => {
            smartHide = settings.get_boolean(smartHideKey);
            followWindow();
        });
        feature.connect(Main.extensionManager, 'extension-state-changed', (_, extension) => {
            if (OTHER_DOCKS.includes(extension.uuid))
                rebuild();
        });
        followWindow();
        rebuild();
    });
}
