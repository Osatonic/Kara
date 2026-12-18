// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {MOTION, Spring, clamp} from '../animation/spring.js';
import {IslandState, State} from '../animation/state.js';
import {containsCorner, corner} from '../geometry/corner.js';
import {styleDesktopMenus} from '../integration/desktopMenu.js';
import {styleApplicationGrid} from '../integration/applicationGrid.js';
import {styleDock} from '../integration/dock.js';
import {DisplayCorners} from '../integration/displayCorners.js';
import {fullscreenExceptionSet} from '../integration/fullscreenCorners.js';
import {ShellAdapter} from '../integration/shell.js';
import {ContourMask} from '../ui/contourMask.js';
import {Background} from '../ui/background.js';
import {activationMode} from './activation.js';
import {innerRadius} from './appearance.js';
import {Lifecycle} from './lifecycle.js';

// Feature modules subscribe to their own settings. Keep unrelated settings
// (dock, OSD, app grid, etc.) out of the Quick Settings refresh path.
const CONTROLLER_SETTINGS = new Set([
    'expanded-width', 'compact-mode', 'inner-radius', 'outer-radius',
    'display-top-corners', 'display-bottom-corners', 'display-fullscreen-corners',
    'fullscreen-corner-exceptions', 'animation-enabled', 'animation-speed',
    'panel-opening-method', 'activation-mode', 'open-on-click', 'open-on-hover',
    'context-inner-radius', 'hidden-components', 'close-on-pointer-leave',
    'color-picker-enabled', 'hover-open-delay', 'hover-close-delay',
    'close-on-outside-click', 'close-on-escape', 'fullscreen-behavior',
    'overview-behavior', 'style-overview-background', 'debug-mode',
]);

export class Controller {
    constructor(settings) {
        this.settings = settings;
        this.resources = new Lifecycle();
        this.integration = new Lifecycle();
        this.state = new IslandState();
        this.springs = {
            width: new Spring(),
            height: new Spring(),
            inner: new Spring(MOTION.cornerDamping),
            top: new Spring(MOTION.cornerDamping),
            side: new Spring(MOTION.cornerDamping),
        };
        // The spring objects live for the controller’s lifetime. Reuse their
        // entries and the geometry buffer across frames, including reversals.
        this.springEntries = Object.entries(this.springs);
        this.frameSize = {};
        this.frameClients = new Set();
        this.resizing = false;
        this.refreshId = 0;
        this.hoverId = 0;
        this.scroll = 0;
    }

    enable() {
        const resources = this.resources;
        const shell = this.shell = new ShellAdapter();
        this.syncOverview = shell.styleOverview(resources);
        shell.styleTransientPanels(resources, this.settings);
        styleDesktopMenus(resources, shell, this.settings);
        styleApplicationGrid(resources, shell, this.settings);
        styleDock(resources, shell, this.settings);
        const displayCorners = this.displayCorners = new DisplayCorners(shell);
        resources.add(() => displayCorners.destroy());
        const background = this.background = new Background();
        this.chrome = new St.Widget({
            reactive: false,
            visible: false,
            name: 'kara-chrome',
            layout_manager: new Clutter.FixedLayout(),
        });
        resources.add(() => this.chrome.destroy());
        this.chrome.add_child(background.actor);
        this.clone = new Clutter.Clone({source: shell.indicators, reactive: false});
        this.chrome.add_child(this.clone);
        this.fallbackButton = this._createButton();
        this.chrome.add_child(this.fallbackButton);

        shell.addChrome(this.chrome);
        this.header = this._createButton();
        resources.add(() => this.header.destroy());
        shell.root.add_child(this.header);
        shell.styleTopBar(resources, this.settings, [this.fallbackButton], this.header);
        this.contourMask = new ContourMask();

        this.timeline = new Clutter.Timeline({
            actor: this.chrome,
            duration: 1000,
            repeat_count: -1,
        });
        resources.add(() => {
            this.timeline.stop();
            this.timeline.run_dispose();
        });
        resources.connect(this.timeline, 'new-frame', () => this._guard(() => this._tick()));

        resources.add(() => this._cancelHover());
        resources.add(() => {
            if (this.refreshId)
                GLib.Source.remove(this.refreshId);
            this.refreshId = 0;
        });

        // Older builds used the current charge as the component ID.
        const previous = this.settings.get_value('available-components').deep_unpack();
        const oldBatteryIds = new Set(previous.filter(([id, title]) =>
            /^extension:\p{Decimal_Number}+$/u.test(id) && /^\s*\p{Decimal_Number}+\s*[%٪]\s*$/u.test(title)).map(([id]) => id));
        const hidden = this.settings.get_strv('hidden-components');
        if (hidden.some(id => oldBatteryIds.has(id))) {
            this.settings.set_strv('hidden-components',
                [...new Set(hidden.map(id => oldBatteryIds.has(id) ? 'system-battery' : id))]);
        }
        this._readSettings();
        const refresh = () => this._queueRefresh();
        resources.connect(this.settings, 'changed', (_, key) => {
            // Unrelated feature settings and catalog publication must not restart hover.
            if (!CONTROLLER_SETTINGS.has(key))
                return;
            const openOnHover = this.options.openOnHover;
            this._cancelHover();
            this._readSettings();
            if (openOnHover !== this.options.openOnHover)
                this.hoverBlocked = false;
            this._queueRefresh();
        });
        resources.connect(shell.layout, 'monitors-changed', refresh);
        resources.connect(shell.panel, 'notify::allocation', refresh);
        resources.connect(shell.panel, 'notify::mapped', refresh);
        resources.connect(shell.panel, 'notify::translation-x', refresh);
        resources.connect(shell.panel, 'notify::translation-y', refresh);
        resources.connect(shell.source, 'notify::allocation', refresh);
        resources.connect(shell.source, 'notify::mapped', refresh);
        resources.connect(shell.session, 'updated', refresh);
        resources.connect(shell.overview, 'showing', refresh);
        resources.connect(shell.overview, 'hidden', refresh);
        resources.connect(shell.display, 'in-fullscreen-changed', refresh);
        resources.connect(shell.display, 'restacked', () => {
            if (this.options.fullscreenCorners && shell.layout.monitors.some(monitor =>
                shell.display.get_monitor_in_fullscreen(monitor.index)))
                refresh();
        });
        resources.connect(shell.context, 'changed', refresh);
        resources.connect(shell.motion, 'notify::enable-animations', refresh);
        resources.connect(shell.motion, 'notify::reduced-motion', refresh);

        resources.connect(shell.stage, 'captured-event', (_, event) => {
            this._pointerEvent(event);
            return Clutter.EVENT_PROPAGATE;
        });
        resources.connect(global.backend.get_cursor_tracker(), 'position-invalidated', () => {
            if (this.state.value !== State.DISABLED && shell.open && !this.keyboardInput)
                this._updateHover();
        });
        resources.connect(shell.stage, 'notify::key-focus', () => this._revealFocus());
        resources.connect(shell.root, 'scroll-event', (_, event) => this._scrollEvent(event));

        this._refresh();
    }

    disable() {
        if (this.disposed)
            return;
        this.disposed = true;
        try {
            this._detach();
        } finally {
            this._reportCleanup(this.resources.clear());
        }
    }

    _reportCleanup(errors) {
        for (const error of errors)
            console.error('[Kara] Cleanup failed', error);
    }

    _createButton() {
        const button = new St.Button({
            style_class: 'kara-reopen',
            reactive: true,
            can_focus: true,
            track_hover: true,
            accessible_name: this.shell.source.accessible_name,
            visible: false,
        });
        button.connect('clicked', () => {
            const type = Clutter.get_current_event()?.type();
            if (this.options.openOnClick ||
                (type !== Clutter.EventType.BUTTON_PRESS && type !== Clutter.EventType.BUTTON_RELEASE))
                this.shell.setOpen(!this.shell.open);
        });
        return button;
    }

    _readSettings() {
        const s = this.settings;
        const activation = activationMode(s);
        this.options = {
            width: s.get_int('expanded-width'),
            compact: s.get_boolean('compact-mode'),
            innerRadius: innerRadius(s),
            outerRadius: s.get_int('outer-radius'),
            topCorners: s.get_boolean('display-top-corners'),
            bottomCorners: s.get_boolean('display-bottom-corners'),
            fullscreenCorners: s.get_boolean('display-fullscreen-corners'),
            fullscreenCornerExceptions: fullscreenExceptionSet(s.get_strv('fullscreen-corner-exceptions')),
            animate: s.get_boolean('animation-enabled'),
            speed: s.get_double('animation-speed'),
            openOnClick: activation === 'click',
            openOnHover: activation === 'hover',
            hiddenComponents: s.get_strv('hidden-components'),
            closeOnLeave: s.get_boolean('close-on-pointer-leave'),
            colorPicker: s.get_boolean('color-picker-enabled'),
            openDelay: s.get_int('hover-open-delay'),
            closeDelay: s.get_int('hover-close-delay'),
            outside: s.get_boolean('close-on-outside-click'),
            escape: s.get_boolean('close-on-escape'),
            fullscreen: s.get_string('fullscreen-behavior'),
            overview: s.get_string('overview-behavior'),
            overviewBackground: s.get_boolean('style-overview-background'),
            debug: s.get_boolean('debug-mode'),
        };
    }

    _eligible() {
        const {shell, options} = this;
        return shell.monitor && !shell.session.isLocked && !shell.session.isGreeter &&
            (!shell.overview.visible || options.overview === 'show') &&
            (!shell.fullscreen || options.fullscreen === 'show') &&
            (shell.source.mapped || (shell.fullscreen && options.fullscreen === 'show'));
    }

    _attach() {
        const {shell} = this;
        this.state.enable();
        this.bounds = null;
        this.rootClip = null;
        shell.root.add_effect(this.contourMask);
        this.integration.add(() => shell.root.remove_effect(this.contourMask));
        this.integration.add(() => this.state.disable());
        shell.attach(this.integration, this.settings, {
            prepare: () => this.state.value !== State.DISABLED && this._eligible(),
            opened: frame => this._guard(() => this._change(true, frame)),
            requestFrame: () => this._startTimeline(),
            addFrameClient: client => {
                this.frameClients.add(client);
                this._startTimeline();
            },
            removeFrameClient: client => this.frameClients.delete(client),
            animateContent: () => this.state.value !== State.DISABLED && this._animate(),
            closed: () => this._guard(() => this._change(false)),
            openOnClick: () => this.options.openOnClick,
            closeOnEscape: () => this.options.escape,
            closeOnOutside: () => this.options.outside,
            hiddenComponents: () => this.options.hiddenComponents,
            changed: () => this._queueRefresh(),
            contextRadii: () => [this.settings.get_int('inner-radius'), this.settings.get_int('outer-radius')],
            coverDisplayCorner: (owner, rect) => this.displayCorners.setCoverage(owner, rect),
            bottomDisplayRadius: monitor => this.displayCorners.bottomRadius(monitor),
        });
        this.integration.add(() => {
            shell.source.remove_style_class_name('kara-compact');
            shell.box.remove_style_class_name('kara-compact');
        });
        this.chrome.show();
        shell.placeChrome(this.chrome);
        if (this.options.debug)
            console.info('[Kara] Attached to GNOME 51 Quick Settings');
    }

    _detach() {
        this.state.disable();
        this._cancelHover();
        try {
            this.timeline?.stop();
            this.chrome?.hide();
            this.header?.hide();
        } finally {
            this._reportCleanup(this.integration.clear());
            this.displayCorners?.setCoverage(this);
            this.bounds = null;
            this.resizing = false;
            this.scroll = 0;
        }
    }

    _queueRefresh() {
        if (this.disposed || this.refreshId)
            return;
        this.refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.refreshId = 0;
            this._guard(() => this._refresh());
            return GLib.SOURCE_REMOVE;
        });
    }

    _guard(action) {
        try {
            action();
        } catch (error) {
            this.disable();
            console.error('[Kara] Runtime error; restored GNOME Quick Settings', error);
        }
    }

    _refresh() {
        const {shell, options} = this;
        this.displayCorners.sync(options);
        this.syncOverview(options);
        if (!this._eligible()) {
            if (this.state.value !== State.DISABLED)
                this._detach();
            return;
        }
        if (this.state.value === State.DISABLED)
            this._attach();

        const compact = options.compact ? 'add_style_class_name' : 'remove_style_class_name';
        shell.box[compact]('kara-compact');
        shell.source[compact]('kara-compact');
        const catalog = shell.syncMenuItems(options.hiddenComponents);
        if (catalog) {
            for (const [key, value] of [
                ['available-components', new GLib.Variant('a(ss)', catalog.available)],
                ['available-component-groups', new GLib.Variant('a{ss}', catalog.groups)],
            ]) {
                if (!value.equal(this.settings.get_value(key)))
                    this.settings.set_value(key, value);
            }
            shell.syncSliders();
        }
        shell.syncColorPicker(options.colorPicker);
        shell.syncOutsideClick();
        shell.syncPanelMenuGeometry();
        this._measure();
        if (!this._animate() && this.timeline.is_playing()) {
            this.timeline.stop();
            this._stepFrameClients(0);
            shell.stepSliders(0);
            this._resetContentMotion(this.shell.open);
            if (!shell.open && shell.root.visible)
                shell.setOpen(false);
            this._snapGeometry();
            this.resizing = false;
            this.state.settle();
        }
        this._paint();
        this._updateHover();
    }

    _measure() {
        const {shell, options} = this;
        const {source, monitor, scale} = shell;
        const panel = shell.panelRect;
        const open = shell.open;
        const measureContent = open || shell.root.visible;
        const anchor = {
            x: panel.x,
            y: panel.y + panel.height,
            width: panel.width,
            height: Math.max(0, monitor.y + monitor.height - panel.y - panel.height -
                this.displayCorners.bottomRadius(monitor)),
        };
        const fallback = !source.mapped;
        const naturalIndicators = (!source.width || (fallback && !this.indicatorSize))
            ? shell.indicators.get_preferred_width(-1)[1] : 0;
        const minWidth = measureContent ? shell.box.get_preferred_width(-1)[0] : 0;
        const triggerWidth = clamp(source.width || naturalIndicators + 20 * scale, 1, panel.width);
        const width = clamp(Math.round(Math.max(minWidth, options.width * scale, triggerWidth)),
            1, panel.width);
        const flare = Math.ceil(options.outerRadius * scale);
        const maximumHeight = Math.max(0, anchor.height - flare);
        const {base: baseHeight, target: submenuHeight} = measureContent
            ? shell.measureMenuHeight(width) : {base: 0, target: 0};
        const actualHeight = Math.ceil(baseHeight + submenuHeight);
        const right = panel.x + panel.width;
        const trigger = {x: right - triggerWidth, y: panel.y, width: triggerWidth, height: panel.height};
        this.bounds = {
            anchor,
            trigger,
            open: {width, height: Math.min(actualHeight, maximumHeight)},
            actualHeight,
            baseHeight,
        };

        const settled = this.state.value === State.COLLAPSED;
        const flareRadius = options.outerRadius * scale;
        const radius = options.innerRadius * scale;
        const targets = {
            width: open ? width : triggerWidth,
            height: open ? this.bounds.open.height : 0,
            inner: open ? radius : Math.min(12 * scale, radius),
            top: open ? flareRadius : 0,
            side: open ? flareRadius : 0,
        };
        for (const [name, spring] of this.springEntries)
            spring.target = targets[name];
        if (settled || !this._animate()) {
            this._snapGeometry();
        } else if (this.springEntries.some(([, spring]) => !spring.settled)) {
            this.resizing = true;
            this._startTimeline();
        }

        this.fallbackButton.visible = fallback && !shell.open;

        const {indicators} = shell;
        this.clone.visible = fallback;
        if (!fallback && indicators.has_allocation()) {
            // Cache the local size for fullscreen when the panel is unmapped.
            this.indicatorSize = indicators.get_size();
        } else if (fallback) {
            const [indicatorWidth, indicatorHeight] = this.indicatorSize ??
                [naturalIndicators, indicators.get_preferred_height(-1)[1]];
            const horizontalPadding = Math.max(0, (trigger.width - indicatorWidth) / 2);
            this.clone.set_position(right - indicatorWidth - horizontalPadding,
                trigger.y + (trigger.height - indicatorHeight) / 2);
            this.clone.set_size(indicatorWidth, indicatorHeight);
        }

        this.fallbackButton.set_position(trigger.x, trigger.y);
        this.fallbackButton.set_size(trigger.width, trigger.height);
        if (!shell.open)
            return;

        shell.root.set_position(right - width, trigger.y);
        shell.pointer.set_width(width);
        this.header.set_position(width - trigger.width, 0);
        this.header.set_size(trigger.width, trigger.height);
        this.header.show();
        this._setScroll(this.scroll);
    }

    _change(open, returningFrame = null) {
        if (this.state.value === State.DISABLED)
            return;

        this._cancelHover();
        this.state.request(open);
        this.shell.placeChrome(this.chrome);
        if (!open) {
            this.header.hide();
            this.shell.syncSplitHover?.(this.shell.pointerPosition);
            this.shell.finishSubmenu();
            this.shell.overlay.remove_all_transitions();
            this.shell.overlay.translation_y = 0;
            this.scroll = 0;
            this.hoverBlocked = this._overTrigger(this.shell.pointerPosition);
        }
        this._measure();
        if (open && this._animate()) {
            const {pointer, overlay, scale} = this.shell;
            for (const actor of [pointer, overlay]) {
                actor.remove_transition('opacity');
                actor.remove_transition('translation-y');
                actor.opacity = returningFrame?.opacity ?? 0;
                actor.translation_y = returningFrame?.y ?? -MOTION.shift * scale;
                const delay = returningFrame === null ? MOTION.fadeDelay : 0;
                actor.ease({opacity: 255, delay, duration: MOTION.fadeIn,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                actor.ease({translation_y: 0, delay, duration: MOTION.glideDuration,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
            }
        }
        if (this.options.debug)
            console.debug(`[Kara] ${this.state.value} at ${this.bounds.open.width} × ${this.bounds.open.height}`);

        if (this._animate()) {
            this._startTimeline();
        } else {
            this._resetContentMotion(open);
            this._snapGeometry();
            this.resizing = false;
            this.state.settle();
        }
        this._paint();
    }

    _resetContentMotion(opaque = false) {
        if (!this.shell)
            return;
        for (const actor of [this.shell.pointer, this.shell.overlay]) {
            actor.remove_transition('opacity');
            actor.remove_transition('translation-y');
            actor.translation_y = 0;
            if (opaque)
                actor.opacity = 255;
        }
    }

    _animate() {
        return this.options.animate && !this.shell.reducedMotion;
    }

    _startTimeline() {
        if (!this.timeline.is_playing()) {
            this.lastFrame = GLib.get_monotonic_time();
            this.timeline.start();
        }
    }

    _snapGeometry() {
        for (const [, spring] of this.springEntries)
            spring.snap();
    }

    _stepFrameClients(dt) {
        for (const client of this.frameClients) {
            if (!client(dt, this.options.speed))
                this.frameClients.delete(client);
        }
        return this.frameClients.size > 0;
    }

    _tick() {
        const time = GLib.get_monotonic_time();
        const dt = (time - this.lastFrame) / 1e6;
        const geometryMoving = this.resizing ||
            this.state.value === State.OPENING || this.state.value === State.CLOSING;
        if (geometryMoving) {
            let settled = true;
            for (const [, spring] of this.springEntries)
                settled = spring.step(dt, this.options.speed) && settled;
            this.resizing = !settled;
            if (settled)
                this.state.settle();
        }
        const slidersMoving = this.shell.stepSliders(dt);
        const menusMoving = this._stepFrameClients(dt);
        if (!this.resizing && !slidersMoving && !menusMoving)
            this.timeline.stop();
        this.lastFrame = time;
        if (geometryMoving) {
            this._paint();
            if (this.shell.open && this.options.closeOnLeave && !this.keyboardInput)
                this._updateHover();
        }
    }

    _paint() {
        const {shell, bounds, springs} = this;
        if (!bounds)
            return;
        for (const [name, spring] of this.springEntries)
            this.frameSize[name] = spring.value;
        const shape = corner(bounds.anchor, this.frameSize);
        this.background.update(shape);
        this.displayCorners.setCoverage(this, shape.height > 0 ? {
            left: shape.x + shape.top, right: bounds.anchor.x + bounds.anchor.width,
            top: shape.y, height: shape.height,
        } : null);
        if (shell.open)
            shell.applySubmenuHeight(shape.height - bounds.baseHeight, springs.height.settled);

        if (!shell.root.visible)
            return;

        const frameHeight = bounds.trigger.height + shape.height;
        if (shell.root.width !== bounds.open.width || shell.root.height !== Math.fround(frameHeight))
            shell.root.set_size(bounds.open.width, frameHeight);
        this.contourMask.update(bounds.open.width, frameHeight, bounds.trigger.height, shape);
        const clipWidth = Math.min(shape.width, bounds.open.width);
        const clip = [bounds.open.width - clipWidth, 0, clipWidth, frameHeight];
        if (!shell.root.has_clip || !this.rootClip || clip.some((value, i) => value !== this.rootClip[i])) {
            shell.root.set_clip(...clip);
            this.rootClip = clip;
        }
    }

    _setScroll(value) {
        const {shell, bounds} = this;
        this.scroll = clamp(value, 0, Math.max(0, bounds.actualHeight - bounds.open.height));
        const offset = Math.round(this.scroll);
        const {width, height} = bounds.open;
        const top = bounds.trigger.height;
        if (shell.pointer.x !== 0 || shell.pointer.y !== top - offset)
            shell.pointer.set_position(0, top - offset);
        if (bounds.actualHeight > height) {
            shell.pointer.set_clip(0, offset, width, height);
            const overlayTop = Math.max(0, top - shell.overlay.y);
            shell.overlay.set_clip(0, overlayTop, width, Math.max(0, top + height - shell.overlay.y - overlayTop));
        } else {
            if (shell.pointer.has_clip)
                shell.pointer.remove_clip();
            if (shell.overlay.has_clip)
                shell.overlay.remove_clip();
        }
    }

    _scrollEvent(event) {
        if (!this.shell.open || !this.bounds || this.bounds.actualHeight <= this.bounds.open.height)
            return Clutter.EVENT_PROPAGATE;
        const direction = event.get_scroll_direction();
        const [, delta] = direction === Clutter.ScrollDirection.SMOOTH
            ? event.get_scroll_delta()
            : [0, direction === Clutter.ScrollDirection.DOWN ? 1 :
                direction === Clutter.ScrollDirection.UP ? -1 : 0];
        if (!delta)
            return Clutter.EVENT_PROPAGATE;
        const before = this.scroll;
        this._setScroll(before + delta * 32 * this.shell.scale);
        return before === this.scroll ? Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;
    }

    _revealFocus() {
        const {shell, bounds} = this;
        if (!bounds || !shell.open || bounds.actualHeight <= bounds.open.height)
            return;
        const focus = shell.stage.get_key_focus();
        if (!focus || (!shell.pointer.contains(focus) && !shell.overlay.contains(focus)))
            return;
        const [, y] = focus.get_transformed_position();
        const [, height] = focus.get_transformed_size();
        const upper = bounds.anchor.y;
        const lower = upper + bounds.open.height;
        if (y < upper)
            this._setScroll(this.scroll + y - upper);
        else if (y + height > lower)
            this._setScroll(this.scroll + y + height - lower);
    }

    _pointerEvent(event) {
        if (this.state.value === State.DISABLED)
            return;
        const type = event.type();
        if (type === Clutter.EventType.KEY_PRESS) {
            this.keyboardInput = true;
            this._cancelHover();
        } else if (type === Clutter.EventType.MOTION || type === Clutter.EventType.BUTTON_PRESS) {
            const wasKeyboard = this.keyboardInput;
            this.keyboardInput = false;
            if (!this.shell.open || wasKeyboard || type === Clutter.EventType.BUTTON_PRESS)
                this._updateHover(event.get_coords());
        }
    }

    _cancelHover() {
        if (this.hoverId)
            GLib.Source.remove(this.hoverId);
        this.hoverId = 0;
        this.hoverAction = null;
        this.hoverOrigin = null;
    }

    _overTrigger([x, y]) {
        const trigger = this.bounds?.trigger;
        return trigger && x >= trigger.x && x < trigger.x + trigger.width &&
            y >= trigger.y && y < trigger.y + trigger.height;
    }

    _hoverIntent(coords) {
        const {shell} = this;
        const shape = this.background?.geometry;
        if (!shape || !this.bounds || this.keyboardInput)
            return null;

        const overTrigger = this._overTrigger(coords);
        if (!overTrigger)
            this.hoverBlocked = false;

        if (!shell.open) {
            return this.options.openOnHover && overTrigger && !this.hoverBlocked && !shell.hasOtherGrab
                ? 'open' : null;
        }
        if (!this.options.closeOnLeave || overTrigger || shell.isSliderDragging?.())
            return null;
        return containsCorner(shape, coords) || shell.isInIsland(coords) ? null : 'close';
    }

    _updateHover(coords = this.shell.pointerPosition) {
        this.shell.syncSplitHover?.(coords);
        const {shell} = this;
        const [x, y] = coords;
        const action = this._hoverIntent(coords);
        if (action === this.hoverAction) {
            const origin = this.hoverOrigin;
            if (action !== 'open' || !origin ||
                Math.hypot(x - origin[0], y - origin[1]) <= MOTION.hoverRestDistance * shell.scale)
                return;
        }
        this._cancelHover();
        if (!action)
            return;

        this.hoverAction = action;
        const opening = action === 'open';
        this.hoverOrigin = opening ? [x, y] : null;
        this.hoverId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
            opening ? this.options.openDelay : this.options.closeDelay, () => {
                const pointer = shell.pointerPosition;
                const origin = this.hoverOrigin;
                this.hoverId = 0;
                this.hoverAction = null;
                this.hoverOrigin = null;
                const moved = origin && Math.hypot(pointer[0] - origin[0], pointer[1] - origin[1]) >
                    MOTION.hoverRestDistance * shell.scale;
                if (!moved && this._hoverIntent(pointer) === action)
                    this._guard(() => shell.setOpen(opening));
                else
                    this._updateHover(pointer);
                return GLib.SOURCE_REMOVE;
            });
    }
}
