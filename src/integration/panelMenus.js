// SPDX-License-Identifier: GPL-3.0-or-later
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {PopupMenu} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {MOTION, Spring, clamp} from '../animation/spring.js';
import {traceSurface} from '../geometry/popupSurface.js';
import {PopupContourMask} from '../ui/contourMask.js';
import {Lifecycle} from '../core/lifecycle.js';
import {bindCalendarAccent} from './accent.js';

export function stylePanelMenus(resources, adapter, settings, hooks) {
    const panel = Main.panel;
    const boxes = [panel._leftBox, panel._centerBox, panel._rightBox];
    const indicators = new Map();
    const styledActors = new Set([adapter.root]);
    const syncGeometry = new Set();
    let keyboard = Clutter.get_current_event()?.type() === Clutter.EventType.KEY_PRESS;
    const updateFocusStyle = actor => {
        if (keyboard)
            actor.add_style_class_name('kara-keyboard-navigation');
        else
            actor.remove_style_class_name('kara-keyboard-navigation');
    };
    const trackInput = (_, event) => {
        const type = event.type();
        const key = type === Clutter.EventType.KEY_PRESS;
        const pointer = type === Clutter.EventType.MOTION || type === Clutter.EventType.BUTTON_PRESS ||
            type === Clutter.EventType.TOUCH_BEGIN;
        if ((key || pointer) && keyboard !== key) {
            keyboard = key;
            for (const actor of styledActors)
                updateFocusStyle(actor);
        }
        return Clutter.EVENT_PROPAGATE;
    };
    resources.connect(adapter.stage, 'captured-event', trackInput);
    resources.connect(adapter.root, 'captured-event', trackInput);
    resources.add(() => adapter.root.remove_style_class_name('kara-keyboard-navigation'));
    updateFocusStyle(adapter.root);
    const scan = () => {
        const present = new Set(Object.values(panel.statusArea).filter(indicator =>
            indicator !== adapter.source &&
            boxes.includes(indicator?.container?.get_parent())));
        for (const [indicator, lifetime] of indicators) {
            if (!present.has(indicator)) {
                lifetime.clear();
                indicators.delete(indicator);
            }
        }
        for (const indicator of present) {
            if (indicators.has(indicator))
                continue;
            const lifetime = new Lifecycle();
            const menuLifetime = new Lifecycle();
            indicators.set(indicator, lifetime);
            lifetime.add(() => menuLifetime.clear());
            const isDateMenu = indicator === panel.statusArea.dateMenu;
            const update = () => {
                menuLifetime.clear();
                if (isDateMenu && !settings.get_boolean('style-date-menu'))
                    return;
                const {menu} = indicator;
                if (menu instanceof PopupMenu && menu.actor === menu._boxPointer &&
                    menu.actor.arrowSide === St.Side.TOP && !menu.actor.has_clip && menu.actor._reposition && menu.actor.get_parent()) {
                    const {actor} = menu;
                    styledActors.add(actor);
                    menuLifetime.add(() => {
                        styledActors.delete(actor);
                        actor.remove_style_class_name('kara-keyboard-navigation');
                    });
                    updateFocusStyle(actor);
                    menuLifetime.connect(actor, 'captured-event', trackInput);
                    const sync = styleMenu(menuLifetime, menu, adapter, hooks, settings, isDateMenu);
                    syncGeometry.add(sync);
                    menuLifetime.add(() => syncGeometry.delete(sync));
                }
            };
            lifetime.connect(indicator, 'menu-set', update);
            if (isDateMenu)
                lifetime.connect(settings, 'changed::style-date-menu', update);
            update();
        }
    };
    for (const box of boxes) {
        resources.connect(box, 'child-added', scan);
        resources.connect(box, 'child-removed', scan);
    }
    resources.add(() => {
        for (const lifetime of indicators.values())
            lifetime.clear();
    });
    scan();
    return () => {
        for (const sync of syncGeometry)
            sync();
    };
}

function styleMenu(resources, menu, adapter, hooks, settings, isDateMenu) {
    const {actor, sourceActor} = menu;
    let destroyed = false;
    const parent = actor.get_parent();
    const surface = new St.DrawingArea({reactive: false, visible: false});
    resources.add(() => surface.destroy());
    parent.insert_child_below(surface, actor);
    resources.add(() => actor.remove_style_class_name('kara-indicator-menu'));
    actor.add_style_class_name('kara-indicator-menu');
    if (isDateMenu) {
        actor.add_style_class_name('kara-date-menu');
        resources.add(() => actor.remove_style_class_name('kara-date-menu'));
        bindCalendarAccent(resources, adapter.context, sourceActor._calendar);
    }
    const mask = new PopupContourMask();
    resources.add(() => {
        if (!destroyed && actor.get_effects().includes(mask))
            actor.remove_effect(mask);
    });
    actor.add_effect(mask);

    const widthSpring = new Spring();
    const heightSpring = new Spring();
    const radius = new Spring(MOTION.cornerDamping);
    const shoulderSpring = new Spring(MOTION.cornerDamping);
    const springs = [widthSpring, heightSpring, radius, shoulderSpring];
    const content = menu.box;
    const opacity = content.opacity;
    const translation = content.translation_y;
    let open = actor.visible;
    let instant = true;
    let contentMotion = null;
    const nativeOpen = actor.open;
    const nativeClose = actor.close;
    const reposition = actor._reposition;
    let closing = null;
    let frame = null;
    let ownsClip = false;
    let docked = false;

    const hideSurface = () => {
        hooks.coverDisplayCorner(surface);
        surface.hide();
    };

    const clearClip = () => {
        if (ownsClip)
            actor.remove_clip();
        ownsClip = false;
    };
    const paint = () => {
        if (!actor.visible || !actor.has_allocation() || !sourceActor.has_allocation())
            return;
        const [x] = actor.get_transformed_position();
        const [sourceX] = sourceActor.get_transformed_position();
        const [sourceWidth] = sourceActor.get_transformed_size();
        const {width, height} = actor;
        const monitor = adapter.layout.findMonitorForActor(sourceActor);
        const panel = adapter.panelRect;
        if (!monitor || ![x, sourceX, sourceWidth, width, height].every(Number.isFinite) ||
            width <= 0 || height <= 0)
            return;
        const anchor = docked ? width : clamp(sourceX + sourceWidth / 2 - x, 0, width);
        const scale = adapter.scale;
        const [innerRadius, outerRadius] = hooks.contextRadii();
        const targets = open ? [width, height, innerRadius * scale, outerRadius * scale] : [0, 0, 0, 0];
        for (const [index, spring] of springs.entries()) {
            spring.target = targets[index];
            if (instant)
                spring.snap();
        }

        const fraction = Math.max(0, widthSpring.value / width);
        const top = panel.y + panel.height;
        const maxHeight = Math.max(0, monitor.y + monitor.height - top -
            (docked ? hooks.bottomDisplayRadius(monitor) : 0));
        const croppedHeight = clamp(heightSpring.value, 0, Math.max(0, maxHeight -
            (docked ? outerRadius * scale : 0)));
        const origin = x + anchor;
        const left = Math.max(monitor.x, origin - anchor * fraction);
        const right = Math.min(monitor.x + monitor.width, origin + (width - anchor) * fraction);
        const croppedWidth = Math.max(0, right - left);
        if (left > x || right < x + width || croppedHeight < height) {
            const clipLeft = Math.max(0, left - x);
            actor.set_clip(clipLeft, 0, Math.max(0, Math.min(width, right - x) - clipLeft),
                Math.min(height, croppedHeight));
            ownsClip = true;
        } else {
            clearClip();
        }

        const corner = clamp(radius.value, 0, Math.min(croppedWidth / 2, croppedHeight / 2));
        mask.update(width, height, left - x, right - x, croppedHeight, corner, docked);
        const shoulder = clamp(shoulderSpring.value, 0, croppedHeight - corner);
        const start = Math.min(shoulder, Math.max(0, left - monitor.x));
        const end = docked ? 0 : Math.min(shoulder, Math.max(0, monitor.x + monitor.width - right));
        const side = docked ? clamp(shoulder, 0, Math.min(croppedWidth - corner, maxHeight - croppedHeight)) : 0;
        const [ok, localX, localY] = parent.transform_stage_point(left - start, top);
        if (!ok || !Number.isFinite(localX) || !Number.isFinite(localY) ||
            croppedHeight < 1 || croppedWidth < 1) {
            hideSurface();
            return;
        }
        const nextFrame = {width: croppedWidth, height: croppedHeight, corner, start, end, side, docked};
        const shapeChanged = !frame || Object.keys(nextFrame).some(key => frame[key] !== nextFrame[key]);
        frame = nextFrame;
        if (surface.get_next_sibling() !== actor)
            parent.set_child_below_sibling(surface, actor);
        surface.set_position(localX, localY);
        surface.set_size(Math.ceil(croppedWidth + start + end), Math.ceil(croppedHeight + side));
        hooks.coverDisplayCorner(surface, docked ? {left, right, top, height: croppedHeight} : null);
        surface.show();
        if (shapeChanged)
            surface.queue_repaint();
    };
    surface.connect('repaint', () => {
        const cr = surface.get_context();
        try {
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            if (!frame)
                return;
            cr.setOperator(Cairo.Operator.OVER);
            cr.setSourceRGB(0, 0, 0);
            traceSurface(cr, frame);
            cr.fill();
        } finally {
            cr.$dispose();
        }
    });
    const updateContent = (dt, snap) => {
        if (!contentMotion)
            return;
        const motion = contentMotion;
        motion.elapsed += dt * 1000;
        const progress = duration => snap ? 1 : clamp((motion.elapsed - motion.delay) / duration, 0, 1);
        const ease = value => 1 - (1 - value) ** 2;
        const fade = progress(open ? MOTION.fadeIn : MOTION.fadeOut);
        const glide = progress(open ? MOTION.glideDuration : MOTION.fadeOut);
        content.opacity = Math.round(motion.opacity + (motion.targetOpacity - motion.opacity) * ease(fade));
        content.translation_y = motion.y + (motion.targetY - motion.y) * (1 - (1 - glide) ** 3);
        if (fade === 1 && glide === 1)
            contentMotion = null;
    };
    const retargetContent = fresh => {
        const shift = MOTION.shift * adapter.scale;
        if (fresh && !instant) {
            content.opacity = 0;
            content.translation_y = translation - shift;
        }
        contentMotion = {
            opacity: content.opacity, y: content.translation_y, elapsed: 0,
            delay: fresh && open ? MOTION.fadeDelay : 0,
            targetOpacity: open ? opacity : 0,
            targetY: open ? translation : translation - shift,
        };
        updateContent(0, instant);
    };
    const run = () => {
        paint();
        if (!instant && (springs.some(spring => !spring.settled) || contentMotion))
            hooks.addFrameClient(tick);
    };
    const finishClose = () => {
        const callback = closing;
        closing = null;
        hideSurface();
        clearClip();
        nativeClose.call(actor, PopupAnimation.NONE, callback);
    };
    resources.add(() => {
        hooks.removeFrameClient(tick);
        hooks.coverDisplayCorner(surface);
        if (destroyed)
            return;
        content.opacity = opacity;
        content.translation_y = translation;
        try {
            if (closing)
                finishClose();
        } finally {
            clearClip();
            actor.queue_relayout();
        }
    });
    resources.replace(actor, '_reposition', box => {
        reposition.call(actor, box);
        const panel = adapter.panelRect;
        const monitor = adapter.layout.findMonitorForActor(sourceActor);
        if (!monitor)
            return;
        const right = monitor.x + monitor.width;
        const [ok, edge, y] = parent.transform_stage_point(right, panel.y + panel.height);
        if (!ok || !Number.isFinite(edge) || !Number.isFinite(y))
            return;
        const width = box.get_width();
        const gap = edge - box.x2;
        const [, outerRadius] = hooks.contextRadii();
        docked = !isDateMenu && width > 0 && width <= monitor.width &&
            gap <= Math.max(24, outerRadius) * adapter.scale;
        box.set_origin(docked ? edge - width : box.x1, y);
    });
    resources.replace(actor, 'open', (animation, callback) => {
        instant = animation === PopupAnimation.NONE || !hooks.animateContent();
        const fresh = !actor.visible;
        closing = null;
        open = true;
        if (!instant && fresh) {
            actor.set_clip(0, 0, 0, 0);
            ownsClip = true;
        }
        retargetContent(fresh);
        nativeOpen.call(actor, PopupAnimation.NONE, callback);
        run();
    });
    resources.replace(actor, 'close', (animation, callback) => {
        if (!actor.visible || animation === PopupAnimation.NONE || !hooks.animateContent()) {
            closing = callback ?? (() => {});
            open = false;
            instant = true;
            for (const spring of springs) {
                spring.target = 0;
                spring.snap();
            }
            contentMotion = null;
            hooks.removeFrameClient(tick);
            finishClose();
            return;
        }
        if (closing)
            return;
        closing = callback ?? (() => {});
        actor._muteInput.enabled = true;
        actor._muteKeys.enabled = true;
        open = false;
        instant = false;
        retargetContent(false);
        run();
    });
    resources.connect(settings, 'changed::inner-radius', run);
    resources.connect(settings, 'changed::outer-radius', run);
    resources.connect(actor, 'notify::allocation', run);
    resources.connect(actor, 'notify::visible', () => {
        if (!actor.visible)
            hideSurface();
    });
    function tick(dt, speed) {
        instant = !hooks.animateContent();
        for (const spring of springs) {
            if (instant)
                spring.snap();
            else
                spring.step(dt, speed);
        }
        updateContent(dt, instant);
        paint();
        const moving = springs.some(spring => !spring.settled) || contentMotion !== null;
        if (!moving && closing)
            finishClose();
        return moving;
    }
    resources.connect(actor, 'destroy', () => {
        destroyed = true;
        resources.clear();
    });
    if (actor.visible)
        paint();
    return run;
}
