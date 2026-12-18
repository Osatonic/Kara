// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import {PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {PopupMenuBase} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {MOTION} from '../animation/spring.js';
import {Lifecycle} from '../core/lifecycle.js';
import {ColorPicker} from './colorPicker.js';
import {styleOverview} from './overview.js';
import {stylePanelMenus} from './panelMenus.js';
import {bindQuickSettingsItems} from './quickSettingsItems.js';
import {styleTopBar} from './topBar.js';
import {styleTransientPanels} from './transientPanels.js';
import {bindLevelMotion} from './levelMotion.js';

export class ShellAdapter {
    constructor() {
        const source = Main.panel.statusArea.quickSettings;
        const menu = source?.menu;
        const manager = Main.panel.menuManager;
        if (Config.PACKAGE_VERSION.split('.')[0] !== '51' ||
            !source?._indicators || !menu?._boxPointer?.setPosition ||
            !menu._overlay || !menu._grid || !menu._dimEffect ||
            !menu._setDimmed || !menu.box || !manager?._keyPress ||
            !manager._clickGesture || !Main.panel._rightBox) {
            throw new Error('Unsupported GNOME Shell Quick Settings layout');
        }

        this.source = source;
        this.menu = menu;
        this.manager = manager;
        this.pointer = menu._boxPointer;
        this.overlay = menu._overlay;
        this.indicators = source._indicators;
        this.box = menu.box;
        this.stage = global.stage;
        this.context = St.ThemeContext.get_for_stage(this.stage);
        this.motion = St.Settings.get();
    }

    get root() {
        return this.menu.actor;
    }

    get layout() {
        return Main.layoutManager;
    }

    get monitor() {
        return this.layout.primaryMonitor;
    }

    get panel() {
        return this.layout.panelBox;
    }

    get panelRect() {
        if (this.panel.mapped && this.panel.has_allocation()) {
            const [x, y] = this.panel.get_transformed_position();
            const [width, height] = this.panel.get_transformed_size();
            this.panelHeight = height;
            return {x, y, width, height};
        }

        // Fullscreen with a hidden panel still needs its configured trigger area.
        const {x, y, width} = this.monitor;
        return {x, y, width, height: this.panelHeight || this.panel.height || 32 * this.scale};
    }

    get overview() {
        return Main.overview;
    }

    get session() {
        return Main.sessionMode;
    }

    get display() {
        return global.display;
    }

    get open() {
        return this.menu.isOpen;
    }

    get submenuOpen() {
        return !!this.menu._activeMenu?.isOpen;
    }

    get reducedMotion() {
        return !this.motion.enable_animations || this.motion.reduced_motion === St.ReducedMotion.REDUCE;
    }

    get scale() {
        return this.context.scale_factor;
    }

    get fullscreen() {
        return this.monitor ? this.display.get_monitor_in_fullscreen(this.monitor.index) : false;
    }

    get hasOtherGrab() {
        const grabActor = this.stage.get_grab_actor();
        return grabActor && grabActor !== this.root;
    }

    get pointerPosition() {
        return global.get_pointer();
    }

    isInIsland([x, y]) {
        const submenu = this.menu._activeMenu?.actor;
        if (!submenu?.mapped)
            return false;
        const picked = this.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        return !!picked && submenu.contains(picked);
    }

    addChrome(actor) {
        this.layout.addTopChrome(actor);
    }

    placeChrome(actor) {
        const anchor = this.open ? this.root : this.panel;
        const group = anchor.get_parent();
        if (actor.get_parent() !== group)
            return;
        if (this.open)
            group.set_child_below_sibling(actor, anchor);
        else
            group.set_child_above_sibling(actor, anchor);
    }

    setOpen(open) {
        if (open)
            this.menu.open({animate: false});
        else
            this.menu.close({animate: false});
    }

    styleOverview(resources) {
        return styleOverview(resources, this, Main.panel);
    }

    styleTopBar(resources, settings, quickSettingsButtons, header) {
        styleTopBar(resources, Main.panel, this, settings, quickSettingsButtons, header);
    }

    styleTransientPanels(resources, settings) {
        styleTransientPanels(resources, this, settings);
    }

    attach(resources, settings, hooks) {
        const {menu, root, source, pointer, overlay, box, manager} = this;
        if (menu.isOpen || root.visible)
            menu.close({animate: false});

        const initial = {
            root: [root.fixed_position_set, root.x, root.y, root.style],
            rootSize: ['min_width', 'natural_width', 'min_height', 'natural_height']
                .map(key => [key, root[key], root[`${key}_set`]]),
            pointer: [pointer.fixed_position_set, pointer.x, pointer.y,
                pointer.min_width, pointer.min_width_set, pointer.natural_width, pointer.natural_width_set],
            rootClip: root.has_clip ? root.get_clip() : null,
            pointerClip: pointer.has_clip ? pointer.get_clip() : null,
            overlayClip: overlay.has_clip ? overlay.get_clip() : null,
            pointerOpacity: pointer.opacity,
            pointerTranslation: pointer.translation_y,
            overlayOpacity: overlay.opacity,
            overlayTranslation: overlay.translation_y,
            positionSource: pointer._sourceActor ?? null,
            arrowAlignment: pointer._arrowAlignment ?? menu._arrowAlignment,
        };
        const gesture = manager._clickGesture;
        let gestureEnabled = null;

        resources.add(() => {
            if (gestureEnabled !== null)
                gesture.enabled = gestureEnabled;
            root.set_position(initial.root[1], initial.root[2]);
            root.fixed_position_set = initial.root[0];
            root.style = initial.root[3];
            for (const [key, value, isSet] of initial.rootSize) {
                root[key] = value;
                root[`${key}_set`] = isSet;
            }
            for (const [actor, clip] of [
                [root, initial.rootClip], [pointer, initial.pointerClip], [overlay, initial.overlayClip],
            ]) {
                if (clip)
                    actor.set_clip(...clip);
                else
                    actor.remove_clip();
            }
            pointer.set_position(initial.pointer[1], initial.pointer[2]);
            pointer.fixed_position_set = initial.pointer[0];
            pointer.min_width = initial.pointer[3];
            pointer.min_width_set = initial.pointer[4];
            pointer.natural_width = initial.pointer[5];
            pointer.natural_width_set = initial.pointer[6];
            pointer.setPosition(initial.positionSource, initial.arrowAlignment);
            pointer.remove_transition('translation-y');
            pointer.translation_y = initial.pointerTranslation;
            overlay.remove_transition('opacity');
            overlay.remove_transition('translation-y');
            overlay.opacity = initial.overlayOpacity;
            overlay.translation_y = initial.overlayTranslation;
            // A closed BoxPointer owns its hidden opacity.
            if (!menu.isOpen && initial.pointerOpacity === 0)
                pointer.opacity = initial.pointerOpacity;
        });

        for (const [actor, name] of [
            [root, 'kara-root'], [source, 'kara-trigger'],
            [pointer, 'kara-pointer'], [box, 'kara-content'],
        ]) {
            actor.add_style_class_name(name);
            resources.add(() => actor.remove_style_class_name(name));
        }
        const systemRow = source._system?._systemItem?.child;
        if (systemRow) {
            const picker = new ColorPicker(settings);
            resources.add(() => picker.destroy());
            const button = new St.Button({
                style_class: 'icon-button',
                can_focus: true,
                icon_name: 'color-select-symbolic',
                accessible_name: _('Pick a color'),
                visible: false,
            });
            button.name = 'kara-pipette';
            resources.add(() => button.destroy());
            systemRow.add_child(button);
            let pending = false;
            let startId = 0;
            const cancelPending = () => {
                pending = false;
                if (startId)
                    GLib.Source.remove(startId);
                startId = 0;
            };
            const startAfterClose = () => {
                if (!pending || menu.isOpen || root.visible || startId)
                    return;
                startId = GLib.idle_add_once(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    startId = 0;
                    pending = false;
                    if (!menu.isOpen && !root.visible && button.visible)
                        void picker.start();
                });
            };
            resources.add(cancelPending);
            resources.connect(root, 'notify::visible', startAfterClose);
            resources.connect(menu, 'open-state-changed', (_, open) => {
                if (open)
                    cancelPending();
                else
                    startAfterClose();
            });
            button.connect('clicked', () => {
                if (pending)
                    return;
                pending = true;
                menu.close({animate: false});
                startAfterClose();
            });
            this.colorPicker = picker;
            this.colorPickerButton = button;
            this.syncColorPicker = enabled => {
                button.visible = enabled;
                if (!enabled) {
                    cancelPending();
                    picker.cancel();
                }
            };
        } else {
            this.syncColorPicker = () => {};
        }
        resources.add(() => {
            this.syncColorPicker = null;
            this.colorPicker = null;
            this.colorPickerButton = null;
        });

        const position = pointer.setPosition;
        resources.replace(pointer, 'setPosition', (_anchor, alignment) =>
            position.call(pointer, null, alignment));
        pointer.setPosition(null, initial.arrowAlignment);

        // Keep the same palette while a submenu is open.
        pointer.remove_transition('@effects.dim.brightness');
        menu._dimEffect.enabled = false;
        resources.replace(menu, '_setDimmed', () => {});

        const open = menu.open;
        const close = menu.close;
        const toggle = menu.toggle;
        resources.replace(menu, 'toggle', () => {
            const type = Clutter.get_current_event()?.type();
            if (!hooks.openOnClick() &&
                (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE))
                return;
            return toggle.call(menu);
        });
        resources.replace(menu, 'open', (params = {}) => {
            if (!hooks.prepare(params))
                return false;
            const returning = !menu.isOpen && pointer.visible
                ? {opacity: pointer.opacity, y: pointer.translation_y} : null;
            if (returning !== null)
                pointer.remove_all_transitions();
            const opened = open.call(menu, {...params, animate: false});
            if (opened)
                hooks.opened(returning);
            return opened;
        });
        resources.replace(menu, 'close', (params = {}) => {
            if (!menu.isOpen && hooks.animateContent())
                return false;

            const animation = new Lifecycle();
            if (menu.isOpen && hooks.animateContent()) {
                const ease = pointer.ease;
                animation.replace(pointer, 'ease', options => ease.call(pointer, {
                    ...options,
                    opacity: 0,
                    duration: MOTION.fadeOut,
                }));
            }
            let closed;
            try {
                closed = close.call(menu, {...params, animate: false});
            } finally {
                animation.clear();
            }
            if (closed)
                hooks.closed();
            return closed;
        });

        const keyPress = manager._keyPress;
        resources.replace(manager, '_keyPress', () => {
            if (manager.activeMenu === menu) {
                const [, symbol] = manager._keyController.get_key();
                if (symbol === Clutter.KEY_Escape) {
                    if (this.submenuOpen) {
                        menu._activeMenu.close({animate: false});
                        return Clutter.EVENT_STOP;
                    }
                    if (!hooks.closeOnEscape())
                        return Clutter.EVENT_STOP;
                }
            }
            return keyPress.call(manager);
        });

        this.syncOutsideClick = () => {
            if (manager.activeMenu === menu) {
                gestureEnabled ??= gesture.enabled;
                gesture.enabled = gestureEnabled && hooks.closeOnOutside();
            } else if (gestureEnabled !== null) {
                gesture.enabled = gestureEnabled;
                gestureEnabled = null;
            }
        };
        resources.add(() => (this.syncOutsideClick = null));
        resources.connect(menu, 'open-state-changed', this.syncOutsideClick);
        resources.connect(this.indicators, 'notify::allocation', hooks.changed);
        resources.connect(this.pointer, 'notify::allocation', hooks.changed);
        resources.connect(this.pointer, 'queue-relayout', hooks.changed);
        resources.connect(this.overlay, 'notify::y', hooks.changed);

        this._bindSubmenuGeometry(resources, hooks.changed);
        this._bindSliders(resources, hooks);
        const items = bindQuickSettingsItems(resources, this, hooks.changed);
        this.syncMenuItems = items.syncMenuItems;
        this.syncSplitHover = items.syncSplitHover;
        resources.add(() => {
            this.syncMenuItems = null;
            this.syncSplitHover = null;
        });
        resources.add(() => {
            // A logical close may still have a visual fade in progress.
            close.call(menu, {animate: false});
            if (pointer.visible)
                pointer.close(PopupAnimation.NONE);
        });
        this._pinContainer(resources);
        resources.add(() => (this.syncPanelMenuGeometry = null));
        this.syncPanelMenuGeometry = stylePanelMenus(resources, this, settings, hooks);
    }

    _bindSliders(resources, hooks) {
        const bindings = new Map();
        resources.add(() => {
            for (const binding of bindings.values())
                binding.resources.clear();
            this.syncSliders = null;
            this.stepSliders = null;
            this.isSliderDragging = null;
        });
        this.isSliderDragging = () => [...bindings.values()].some(item => item.dragging);

        const canAnimate = item => this.open && item.slider.mapped && !item.dragging &&
            hooks.animateContent();

        this.syncSliders = () => {
            const {source} = this;
            for (const indicator of [source._volumeOutput, source._volumeInput, source._brightness]) {
                for (const control of indicator?.quickSettingsItems ?? []) {
                    const {slider} = control;
                    if (!slider || bindings.has(slider))
                        continue;
                    const signals = new Lifecycle();
                    slider.add_style_class_name('kara-slider');
                    signals.add(() => slider.remove_style_class_name('kara-slider'));
                    const item = {slider, resources: signals, dragging: false};
                    bindings.set(slider, item);
                    item.motion = bindLevelMotion(signals, slider, () => canAnimate(item), hooks.requestFrame);
                    signals.connect(slider, 'drag-begin', () => {
                        item.dragging = true;
                        item.motion.update();
                    });
                    signals.connect(slider, 'drag-end', () => {
                        item.dragging = false;
                        item.motion.update();
                    });
                    signals.connect(slider, 'destroy', () => {
                        bindings.delete(slider);
                        signals.clear();
                    });
                }
            }
        };

        this.stepSliders = dt => {
            let moving = false;
            for (const {motion} of bindings.values())
                moving = motion.step(dt) || moving;
            return moving;
        };
    }

    _bindSubmenuGeometry(resources, changed) {
        const bindings = new Map();
        resources.add(() => {
            try {
                this.finishSubmenu();
            } finally {
                for (const binding of bindings.values()) {
                    for (const error of binding.clear())
                        console.error('[Kara] Submenu cleanup failed', error);
                }
                bindings.clear();
            }
        });

        const bind = actor => {
            const submenu = actor._delegate;
            if (bindings.has(actor) || !(submenu instanceof PopupMenuBase) ||
                !actor.has_style_class_name?.('quick-toggle-menu-container'))
                return;
            const binding = new Lifecycle();
            bindings.set(actor, binding);
            const {height, clip_to_allocation: clip} = actor;
            const opacity = submenu.box.opacity;
            let destroyed = false;
            binding.add(() => {
                if (destroyed)
                    return;
                if (submenu.isOpen)
                    submenu.close({animate: false});
                actor.height = height;
                actor.clip_to_allocation = clip;
                submenu.box.opacity = opacity;
            });
            actor.clip_to_allocation = true;

            binding.replace(submenu, 'open', (params = {}) => {
                if (this.animatedSubmenu && this.animatedSubmenu !== submenu)
                    this.finishSubmenu();
                if (!PopupMenuBase.prototype.open.call(submenu, params))
                    return false;
                this.animatedSubmenu = submenu;
                this.submenuBase = null;
                submenu.box.opacity = 255;
                changed();
                return true;
            });
            binding.replace(submenu, 'close', (params = {}) => {
                if (!PopupMenuBase.prototype.close.call(submenu, params))
                    return false;
                if (!this.open)
                    this.finishSubmenu();
                changed();
                return true;
            });
            binding.connect(actor, 'destroy', () => {
                destroyed = true;
                if (this.animatedSubmenu === submenu) {
                    this.animatedSubmenu = null;
                    this.submenuBase = null;
                }
                bindings.delete(actor);
                binding.clear();
                changed();
            });
        };

        for (const actor of this.overlay.get_children())
            bind(actor);
        resources.connect(this.overlay, 'child-added', (_, actor) => bind(actor));
    }

    measureMenuHeight(width) {
        const submenu = this.animatedSubmenu;
        if (!submenu)
            return {base: Math.ceil(this.box.get_preferred_height(width)[1]), target: 0};

        if (this.submenuBase?.width !== width) {
            const current = submenu.actor.height;
            submenu.actor.height = 0;
            try {
                const [, base] = this.box.get_preferred_height(width);
                this.submenuBase = {width, height: Math.ceil(base)};
            } finally {
                submenu.actor.height = current;
            }
        }

        const base = this.submenuBase.height;
        const [, natural] = submenu.box.get_preferred_height(-1);
        return {base, target: submenu.isOpen ? natural : 0};
    }

    applySubmenuHeight(height, settled) {
        const submenu = this.animatedSubmenu;
        if (!submenu)
            return;
        submenu.actor.height = Math.max(0, height);
        if (settled && !submenu.isOpen)
            this.finishSubmenu();
    }

    finishSubmenu() {
        const submenu = this.animatedSubmenu;
        if (!submenu)
            return;
        this.animatedSubmenu = null;
        if (submenu.isOpen)
            submenu.close({animate: false});
        submenu.actor.height = 0;
        submenu.actor.hide();
        submenu.emit('menu-closed');
    }

    _pinContainer(resources) {
        const {container} = this.source;
        const panel = Main.panel;
        const original = container.get_parent();
        const originalChildren = original?.get_children() ?? [];
        const oldIndex = originalChildren.indexOf(container);
        const rtl = panel.text_direction === Clutter.TextDirection.RTL;
        const edge = rtl ? panel._leftBox : panel._rightBox;
        if (original !== panel._rightBox && original !== panel._leftBox)
            throw new Error('Quick Settings button has an unexpected panel parent');

        let moved = false;
        const pin = () => {
            if (container.get_parent() !== edge)
                return;
            const index = rtl ? 0 : edge.get_n_children() - 1;
            if (edge.get_child_at_index(index) !== container) {
                edge.set_child_at_index(container, index);
                moved = true;
            }
        };
        resources.add(() => {
            if (!moved)
                return;
            if (original !== edge) {
                const parent = container.get_parent();
                if (parent && parent !== edge)
                    return;
                if (parent)
                    edge.remove_child(container);
                original.insert_child_at_index(container, Math.min(oldIndex, original.get_n_children()));
                return;
            }
            if (container.get_parent() !== edge)
                return;

            const next = originalChildren.slice(oldIndex + 1).find(child => child.get_parent() === edge);
            const previous = originalChildren.slice(0, oldIndex).reverse().find(child => child.get_parent() === edge);
            if (next)
                edge.set_child_below_sibling(container, next);
            else if (previous)
                edge.set_child_above_sibling(container, previous);
            else
                edge.set_child_at_index(container, Math.min(oldIndex, edge.get_n_children() - 1));
        });
        if (original !== edge) {
            moved = true;
            original.remove_child(container);
            edge.add_child(container);
        }
        resources.connect(edge, 'child-added', pin);
        pin();
    }

}
