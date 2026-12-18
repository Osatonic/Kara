// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {MOTION} from '../animation/spring.js';
import {animationsEnabled, bindReveal} from '../ui/surfaceReveal.js';
import {Lifecycle} from '../core/lifecycle.js';
import {bindLevelMotion} from './levelMotion.js';
import {quickSettingsAccent} from './accent.js';

function styleBanners(resources, shell, settings) {
    const tray = Main.messageTray;
    const bin = tray?._bannerBin;
    if (!bin || !tray.get_parent())
        return;

    const reveal = bindReveal(resources, shell, settings, tray, bin, () => shell.monitor);
    const style = 'kara-notification';
    resources.add(() => bin.remove_style_class_name(style));
    const bannerInput = new Lifecycle();
    let boundBanner = null;
    const bindClick = banner => {
        if (banner === boundBanner)
            return;
        bannerInput.clear();
        boundBanner = banner;
        if (!banner || typeof banner.close !== 'function')
            return;
        let savedStyle = banner.style;
        let widthStyle = null;
        const updateWidth = () => {
            if (!shell.monitor)
                return;
            if (banner.style !== widthStyle)
                savedStyle = banner.style;
            const prefix = savedStyle ? savedStyle.trimEnd().replace(/;?$/, ';') : '';
            const width = Math.max(1, Math.min(450, Math.floor(shell.monitor.width / shell.scale) - 48));
            widthStyle = `${prefix} width: ${width}px;`;
            if (banner.style !== widthStyle)
                banner.style = widthStyle;
        };
        bannerInput.connect(shell.layout, 'monitors-changed', updateWidth);
        bannerInput.connect(shell.context, 'changed', updateWidth);
        bannerInput.add(() => {
            if (banner.style === widthStyle)
                banner.style = savedStyle;
        });
        updateWidth();
        const closeButton = banner._header?.closeButton;
        if (closeButton?.visible) {
            closeButton.hide();
            bannerInput.add(() => {
                if (closeButton.get_parent())
                    closeButton.show();
            });
        }
        const mask = banner.button_mask;
        banner.button_mask = mask | St.ButtonMask.SECONDARY;
        bannerInput.add(() => {
            if (banner.button_mask === (mask | St.ButtonMask.SECONDARY))
                banner.button_mask = mask;
        });
        bannerInput.connect(banner, 'clicked', (_, button) => {
            if (button !== Clutter.BUTTON_SECONDARY)
                return;
            GObject.signal_stop_emission_by_name(banner, 'clicked');
            if (banner === tray._banner && !reveal.closing)
                banner.close();
        });
        bannerInput.connect(banner, 'destroy', () => {
            boundBanner = null;
            bannerInput.clear();
        });
    };
    resources.add(() => bannerInput.clear());
    // Let a banner that was already visible finish with GNOME’s callbacks.
    let existingBanner = tray._banner;
    const ease = bin.ease;
    resources.replace(bin, 'ease', options => {
        if (existingBanner && tray._banner === existingBanner)
            return ease.call(bin, options);
        existingBanner = null;
        if (Object.hasOwn(options, 'y')) {
            bin.add_style_class_name(style);
            bin.y = 0;
            bin.scale_x = bin.scale_y = 1;
            const opening = options.y === 0 && !options.onStopped;
            if (opening)
                bindClick(tray._banner);
            else {
                const {onStopped} = options;
                const visibleDismissal = tray.mapped && Main.sessionMode.hasNotifications &&
                    tray._notificationRemoved;
                options = {...options,
                    duration: visibleDismissal ? MOTION.fadeOut : options.duration,
                    onStopped: completed => {
                        if (completed)
                            onStopped?.(true);
                    }};
            }
            reveal.move(opening, options);
        } else if (!Object.hasOwn(options, 'opacity')) {
            return ease.call(bin, options);
        }
        return undefined;
    });
    resources.connect(tray, 'notify::visible', () => {
        if (!tray.visible && !tray._banner) {
            existingBanner = null;
            reveal.reset();
            bin.remove_style_class_name(style);
        }
    });
}

function levelKind(icon) {
    for (const name of icon?.get_names?.() ?? []) {
        if (/^(audio-volume|microphone-sensitivity)/.test(name))
            return 'volume';
        if (/^(display-brightness|keyboard-brightness)/.test(name))
            return 'brightness';
    }
    return null;
}

function makeVerticalLevel(win, resources, isDestroyed) {
    const box = win._hbox;
    const level = win._level;
    const icon = win._icon;
    const column = level.get_parent();
    const index = column.get_children().indexOf(level);
    const state = {
        orientation: box.orientation,
        iconIndex: box.get_children().indexOf(icon),
        iconAlign: icon.x_align,
        columnAlign: column.x_align,
        direction: level.get_text_direction(),
        rotation: level.rotation_angle_z,
        translation: level.translation_y,
    };
    const track = new St.Widget({
        style_class: 'kara-osd-vertical-track',
        layout_manager: new Clutter.FixedLayout(),
        x_align: Clutter.ActorAlign.CENTER,
        visible: level.visible,
    });
    // Keep GNOME's column visibility check working through the extra container.
    resources.connect(level, 'notify::visible', () => track.visible = level.visible);
    const alignTrack = () => {
        if (level.has_allocation() && Number.isFinite(level.width))
            level.translation_y = level.width;
    };
    resources.connect(level, 'notify::allocation', alignTrack);
    resources.add(() => {
        if (isDestroyed())
            return;
        track.remove_child(level);
        column.remove_child(track);
        track.destroy();
        column.insert_child_at_index(level, index);
        level.rotation_angle_z = state.rotation;
        level.translation_y = state.translation;
        level.set_text_direction(state.direction);
        box.orientation = state.orientation;
        box.set_child_at_index(icon, state.iconIndex);
        icon.x_align = state.iconAlign;
        column.x_align = state.columnAlign;
    });
    column.remove_child(level);
    column.insert_child_at_index(track, index);
    track.add_child(level);
    level.set_text_direction(Clutter.TextDirection.LTR);
    level.rotation_angle_z = -90;
    alignTrack();
    box.orientation = Clutter.Orientation.VERTICAL;
    box.set_child_at_index(icon, box.get_n_children() - 1);
    icon.x_align = column.x_align = Clutter.ActorAlign.CENTER;
}

function styleOsdWindows(resources, shell, settings) {
    const manager = Main.osdWindowManager;
    if (typeof manager?._showOsdWindow !== 'function')
        return;
    const dateMenu = Main.panel.statusArea.dateMenu?.menu;
    const blocked = () => dateMenu?.isOpen || dateMenu?.actor.visible;
    const windows = new Map();
    const showOsdWindow = manager._showOsdWindow.bind(manager);

    const bind = win => {
        const lifetime = new Lifecycle();
        const layout = new Lifecycle();
        const actor = win._hbox;
        let edge = 'bottom';
        const reveal = bindReveal(lifetime, shell, settings, win, actor, () =>
            shell.layout.monitors[win._monitorIndex], {getEdge: () => edge});
        const style = 'kara-level-osd';
        let themed = false;
        let destroyed = false;
        const outgoing = new Set();
        const icon = win._icon;
        const clearSwap = () => {
            icon.remove_transition('translation-y');
            icon.remove_transition('opacity');
            icon.translation_y = 0;
            icon.opacity = 255;
            for (const ghost of outgoing)
                ghost.destroy();
            outgoing.clear();
        };
        const fadeOldIcon = () => {
            if (!icon.mapped || !icon.has_allocation() || !icon.get_paint_opacity())
                return;
            const group = win.get_parent();
            const ghost = new St.Icon({gicon: icon.gicon, style_class: icon.style_class,
                style: icon.style, icon_size: Math.round(icon.width / shell.scale),
                width: icon.width, height: icon.height, opacity: icon.get_paint_opacity()});
            const [x, y] = icon.get_transformed_position();
            const [, left, top] = group.transform_stage_point(x, y);
            ghost.set_position(left, top);
            group.insert_child_above(ghost, win);
            outgoing.add(ghost);
            ghost.ease({translation_y: -MOTION.shift * shell.scale, opacity: 0,
                duration: MOTION.fadeOut, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    outgoing.delete(ghost);
                    ghost.destroy();
                }});
        };
        const level = win._level;
        let originalLevelStyle;
        let appliedLevelStyle = null;
        const syncAccent = () => {
            if (!themed)
                return;
            if (appliedLevelStyle === null || level.style !== appliedLevelStyle)
                originalLevelStyle = level.style;
            const {fill} = quickSettingsAccent(shell.context);
            const prefix = originalLevelStyle ? originalLevelStyle.trimEnd().replace(/;?$/, ';') : '';
            appliedLevelStyle = `${prefix} -barlevel-active-background-color: ${fill};`;
            if (level.style !== appliedLevelStyle)
                level.style = appliedLevelStyle;
        };
        lifetime.connect(shell.context, 'changed', syncAccent);
        const levelTimeline = new Clutter.Timeline({actor: shell.stage, duration: 1000, repeat_count: -1});
        let levelTime = 0;
        const canAnimateLevel = () => themed && win.visible && level.mapped && animationsEnabled(settings, shell);
        const levelMotion = bindLevelMotion(lifetime, level, canAnimateLevel, () => {
            if (!levelTimeline.is_playing()) {
                levelTime = GLib.get_monotonic_time();
                levelTimeline.start();
            }
        });
        lifetime.connect(levelTimeline, 'new-frame', () => {
            const now = GLib.get_monotonic_time();
            if (!levelMotion.step((now - levelTime) / 1e6))
                levelTimeline.stop();
            levelTime = now;
        });
        lifetime.add(() => levelTimeline.stop());
        const easeLevel = level.ease_property;
        lifetime.replace(level, 'ease_property', (property, value, options) => {
            if (property !== 'value' || !levelKind(win._icon.gicon))
                return easeLevel.call(level, property, value, options);
            level.remove_transition('value');
            level.value = value;
            return undefined;
        });
        const reset = () => {
            if (!themed || destroyed)
                return;
            clearSwap();
            themed = false;
            if (level.style === appliedLevelStyle)
                level.style = originalLevelStyle;
            appliedLevelStyle = null;
            levelMotion.update();
            layout.clear();
            actor.remove_style_class_name(style);
            actor.remove_style_class_name('kara-level-osd-side');
            edge = 'bottom';
        };
        lifetime.add(reset);
        const show = win.show;
        lifetime.replace(win, 'show', (...args) => {
            if (levelKind(win._icon.gicon)) {
                if (blocked())
                    return;
                if (!themed) {
                    themed = true;
                    edge = settings.get_string('level-osd-edge');
                    actor.add_style_class_name(style);
                    if (edge !== 'bottom') {
                        actor.add_style_class_name('kara-level-osd-side');
                        makeVerticalLevel(win, layout, () => destroyed);
                    }
                    syncAccent();
                }
            } else if (themed) {
                reveal.reset();
                reset();
                if (win.visible) {
                    win.remove_transition('opacity');
                    win.opacity = 255;
                }
            }
            show.call(win, ...args);
            if (themed && win.visible && !reveal.open)
                reveal.move(true);
        });
        const ease = win.ease;
        lifetime.replace(win, 'ease', options => {
            if (!themed || !Object.hasOwn(options, 'opacity'))
                return ease.call(win, options);
            win.opacity = 255;
            reveal.move(options.opacity > 0, blocked() ? {...options, duration: 0} : options);
            return undefined;
        });
        lifetime.connect(win, 'notify::visible', () => {
            if (!win.visible) {
                reveal.reset();
                reset();
            }
        });
        lifetime.connect(win, 'destroy', () => {
            destroyed = true;
            layout.clear();
            reveal.markDestroyed();
            windows.delete(win);
            lifetime.clear();
        });
        lifetime.add(clearSwap);
        windows.set(win, {lifetime,
            show(kind, args) {
                if (blocked())
                    return;
                const swap = win.visible && themed && kind !== levelKind(win._icon.gicon);
                const animate = swap && actor.mapped && animationsEnabled(settings, shell);
                if (animate)
                    fadeOldIcon();
                showOsdWindow(...args);
                if (animate) {
                    icon.remove_transition('translation-y');
                    icon.remove_transition('opacity');
                    icon.translation_y = MOTION.shift * shell.scale;
                    icon.opacity = 0;
                    icon.ease({translation_y: 0, opacity: 255, duration: MOTION.fadeOut,
                        mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
                }
            },
            hideLevel() {
                if (win.visible && themed) {
                    win.cancel();
                    reveal.finishClosing();
                }
            }});
    };

    const sync = () => {
        for (const win of manager?._osdWindows ?? []) {
            if (win?._hbox && win._icon && win._level && typeof win.cancel === 'function' &&
                win.get_parent() && !windows.has(win))
                bind(win);
        }
    };
    resources.add(() => {
        for (const {lifetime} of windows.values())
            lifetime.clear();
        windows.clear();
    });
    resources.connect(shell.layout, 'monitors-changed', sync);
    resources.connect(settings, 'changed::level-osd-edge', () => {
        for (const {hideLevel} of windows.values())
            hideLevel();
    });
    resources.replace(manager, '_showOsdWindow', (index, icon, label, level, maxLevel) => {
        const binding = windows.get(manager._osdWindows[index]);
        const kind = levelKind(icon);
        if (kind && binding)
            binding.show(kind, [index, icon, null, level, maxLevel]);
        else {
            showOsdWindow(index, icon, label, level, maxLevel);
        }
    });
    if (dateMenu) {
        resources.connect(dateMenu, 'open-state-changed', (_, open) => {
            if (open) {
                for (const {hideLevel} of windows.values())
                    hideLevel();
            }
        });
    }
    sync();
}

export function styleTransientPanels(resources, shell, settings) {
    resources.bindFeature(settings, 'style-notification-banners', lifetime =>
        styleBanners(lifetime, shell, settings));
    resources.bindFeature(settings, 'style-level-osd', lifetime =>
        styleOsdWindows(lifetime, shell, settings));
}
