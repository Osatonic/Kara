// SPDX-License-Identifier: GPL-3.0-or-later
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import St from 'gi://St';

import {MOTION, Spring, clamp} from '../animation/spring.js';
import {traceSurface} from '../geometry/popupSurface.js';
import {PopupContourMask} from '../ui/contourMask.js';

export function animationsEnabled(settings, shell) {
    return settings.get_boolean('animation-enabled') && !shell.reducedMotion;
}

export function bindReveal(resources, shell, settings, owner, actor, getMonitor, {
    fromBottom = false,
    getEdge = () => fromBottom ? 'bottom' : 'top',
    getAnchorX = null,
    getEdgePosition = null,
    rounded = getAnchorX !== null,
    drawSurface = true,
    shouldDrawSurface = () => true,
    contentActor = actor,
    getExpandedSize = null,
    getCollapsedSize = null,
    getShoulderInset = () => 0,
    surfaceName = 'kara-transient-surface',
    onContour = null,
} = {}) {
    const surface = drawSurface
        ? new St.DrawingArea({name: surfaceName, reactive: false, visible: false}) : null;
    const floating = getAnchorX !== null;
    const group = owner.get_parent();
    if (surface) {
        group.insert_child_below(surface, owner);
        resources.add(() => surface.destroy());
    }
    const mask = new PopupContourMask();
    const baselineX = actor.translation_x;
    const baselineY = actor.translation_y;
    const baselineChildTransform = contentActor.get_child_transform();
    const widthSpring = new Spring();
    const heightSpring = new Spring();
    const radiusSpring = new Spring(MOTION.cornerDamping);
    const shoulderSpring = new Spring(MOTION.cornerDamping);
    const springs = [widthSpring, heightSpring, radiusSpring, shoulderSpring];
    const timeline = new Clutter.Timeline({actor: shell.stage, duration: 1000, repeat_count: -1});
    let frame = null;
    let moving = null;
    let active = false;
    let open = false;
    let clipped = false;
    let lastTime = 0;
    let destroyed = false;
    let opacity = 0;
    let contentOffset = 0;
    let lastOffset = 0;
    let translatedX = false;

    const isSide = edge => edge === 'left' || edge === 'right';
    const isEnd = edge => edge === 'bottom' || edge === 'right';
    const ready = () => owner.mapped && actor.has_allocation() && actor.width > 0 && actor.height > 0;

    const restoreGeometry = () => {
        if (!active)
            return;
        active = false;
        surface?.hide();
        onContour?.(null);
        if (destroyed)
            return;
        if (clipped)
            actor.remove_clip();
        clipped = false;
        actor.remove_effect(mask);
        if (translatedX) {
            actor.translation_x = baselineX;
            translatedX = false;
        }
        actor.translation_y = baselineY;
        contentActor.opacity = 255;
        if (baselineChildTransform && lastOffset !== 0)
            contentActor.set_child_transform(baselineChildTransform);
        lastOffset = 0;
    };

    function updateTargets() {
        const sideways = isSide(getEdge());
        const collapsed = getCollapsedSize?.();
        const expanded = getExpandedSize?.();
        const breadth = sideways ? actor.height : actor.width;
        const depth = sideways ? actor.width : actor.height;
        widthSpring.target = open
            ? (expanded?.width ?? Math.max(0, breadth - 2 * getShoulderInset()))
            : (collapsed?.width ?? 0);
        heightSpring.target = open ? (expanded?.height ?? depth) : (collapsed?.height ?? 0);
        radiusSpring.target = open || collapsed ? settings.get_int('inner-radius') * shell.scale : 0;
        shoulderSpring.target = open || collapsed ? settings.get_int('outer-radius') * shell.scale : 0;
    }

    function paint() {
        if (!active || !ready()) {
            surface?.hide();
            return;
        }
        const monitor = getMonitor();
        if (!monitor)
            return;
        const side = getEdge();
        const sideways = isSide(side);
        const reverse = isEnd(side);
        const [stageX, stageY] = actor.get_transformed_position();
        // Work in breadth/depth coordinates, then map them back to the screen.
        const [x, y, width, height, crossStart, crossSize, depthStart, depthSize] = sideways
            ? [stageY, stageX, actor.height, actor.width, monitor.y, monitor.height, monitor.x, monitor.width]
            : [stageX, stageY, actor.width, actor.height, monitor.x, monitor.width, monitor.y, monitor.height];
        let edge = depthStart + (reverse ? depthSize : 0);
        if (getEdgePosition) {
            edge = getEdgePosition();
        } else if (floating) {
            edge = reverse ? y + height : y;
        } else if (side === 'top' && monitor.index === shell.monitor?.index && shell.panel.mapped) {
            const panel = shell.panelRect;
            edge = panel.y + panel.height;
        }
        if (![x, y, width, height, edge].every(Number.isFinite) || width <= 0 || height <= 0)
            return;

        const translation = edge + (reverse ? -height : 0) - y;
        const center = sideways ? crossStart + crossSize / 2 : x + width / 2;
        if (sideways) {
            if (Math.abs(translation) > 0.01) {
                actor.translation_x += translation;
                translatedX = true;
            }
            const crossTranslation = center - width / 2 - x;
            if (Math.abs(crossTranslation) > 0.01)
                actor.translation_y += crossTranslation;
        } else if (!floating && Math.abs(translation) > 0.01) {
            actor.translation_y += translation;
        }
        const alpha = Math.round(opacity);
        if (contentActor.opacity !== alpha)
            contentActor.opacity = alpha;
        const signedOffset = reverse ? contentOffset : -contentOffset;
        if (baselineChildTransform && signedOffset !== lastOffset) {
            lastOffset = signedOffset;
            const transform = new Graphene.Matrix().init_from_matrix(baselineChildTransform);
            transform.translate(new Graphene.Point3D({
                x: sideways ? signedOffset : 0, y: sideways ? 0 : signedOffset, z: 0,
            }));
            contentActor.set_child_transform(transform);
        }
        const inset = getShoulderInset();
        // Keep the decorative part of the contour inside the actor allocation.
        const collapsed = getCollapsedSize?.();
        const bodyWidth = width - 2 * inset;
        const visibleWidth = clamp(widthSpring.value, Math.min(bodyWidth, collapsed?.width ?? 0), bodyWidth);
        const visibleHeight = clamp(heightSpring.value, Math.min(height, collapsed?.height ?? 0), height);
        const anchorX = getAnchorX?.();
        const anchor = Number.isFinite(anchorX) ? clamp(anchorX - x, 0, width) / width : 0.5;
        const offset = (width - visibleWidth) * anchor;
        const depthOffset = reverse ? height - visibleHeight : 0;
        const radius = clamp(radiusSpring.value, 0, Math.min(visibleWidth / 2, visibleHeight / 2));
        const wing = inset > 0
            ? clamp(shoulderSpring.value, 0, Math.min(offset, width - offset - visibleWidth, visibleHeight - radius))
            : 0;
        const clipWidth = visibleWidth + 2 * wing;
        if (clipWidth < width || visibleHeight < height) {
            if (sideways)
                actor.set_clip(depthOffset, offset - wing, visibleHeight, clipWidth);
            else
                actor.set_clip(offset - wing, depthOffset, clipWidth, visibleHeight);
            clipped = true;
        } else if (clipped) {
            actor.remove_clip();
            clipped = false;
        }
        onContour?.({x: offset, y: height - visibleHeight,
            width: visibleWidth, height: visibleHeight, radius});
        mask.update(actor.width, actor.height, offset, offset + visibleWidth, visibleHeight,
            radius, false, reverse, sideways, rounded, wing);
        if (!surface)
            return;
        if (visibleWidth < 1 || visibleHeight < 1 || !shouldDrawSurface()) {
            surface?.hide();
            return;
        }
        // The contour can overshoot the content allocation without stretching the controls.
        const origin = floating ? x + width * anchor : center;
        const roomBefore = anchor > 0 ? (origin - crossStart) / anchor : Infinity;
        const roomAfter = anchor < 1 ? (crossStart + crossSize - origin) / (1 - anchor) : Infinity;
        const maxWidth = Math.min(roomBefore, roomAfter);
        const maxDepth = reverse ? edge - depthStart : depthStart + depthSize - edge;
        const depth = Math.max(visibleHeight, Math.min(heightSpring.value, maxDepth));
        const contourWidth = Math.max(visibleWidth, Math.min(widthSpring.value, maxWidth));
        const contourRadius = clamp(radiusSpring.value, 0, Math.min(contourWidth / 2, depth / 2));
        const shoulder = rounded ? 0 : clamp(shoulderSpring.value, 0, depth - contourRadius);
        const left = origin - contourWidth * anchor;
        const start = clamp(left - crossStart, 0, shoulder);
        const end = clamp(crossStart + crossSize - left - contourWidth, 0, shoulder);
        const cross = left - start;
        const surfaceDepth = reverse ? edge - depth : edge;
        const [ok, localX, localY] = group.transform_stage_point(
            sideways ? surfaceDepth : cross, sideways ? cross : surfaceDepth);
        if (!ok)
            return;
        // Only follow native stacking while visible; never take input.
        if (surface.get_next_sibling() !== owner)
            group.set_child_below_sibling(surface, owner);
        surface.set_position(localX, localY);
        const breadth = Math.ceil(contourWidth + start + end);
        surface.set_size(sideways ? Math.ceil(depth) : breadth, sideways ? breadth : Math.ceil(depth));
        const nextFrame = {width: contourWidth, height: depth, corner: contourRadius, start, end,
            docked: false, side};
        if (!frame || Object.keys(nextFrame).some(key => frame[key] !== nextFrame[key])) {
            frame = nextFrame;
            surface.queue_repaint();
        }
        surface.show();
    }

    function repaint() {
        const cr = surface.get_context();
        try {
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            if (frame) {
                cr.setOperator(Cairo.Operator.OVER);
                cr.setSourceRGB(0, 0, 0);
                if (frame.side === 'bottom') {
                    cr.translate(0, frame.height);
                    cr.scale(1, -1);
                } else if (isSide(frame.side)) {
                    if (frame.side === 'right')
                        cr.translate(frame.height, 0);
                    cr.rotate(Math.PI / 2);
                    if (frame.side === 'left')
                        cr.scale(1, -1);
                }
                if (rounded && frame.corner > 0) {
                    const {width, height, corner} = frame;
                    const quarter = Math.PI / 2;
                    cr.arc(width - corner, corner, corner, -quarter, 0);
                    cr.arc(width - corner, height - corner, corner, 0, quarter);
                    cr.arc(corner, height - corner, corner, quarter, Math.PI);
                    cr.arc(corner, corner, corner, Math.PI, 3 * quarter);
                    cr.closePath();
                } else {
                    traceSurface(cr, frame);
                }
                cr.fill();
            }
        } finally {
            cr.$dispose();
        }
    }
    if (surface)
        resources.connect(surface, 'repaint', repaint);

    function finish(completed) {
        const motion = moving;
        moving = null;
        timeline.stop();
        if (completed)
            motion?.options.onComplete?.();
        motion?.options.onStopped?.(completed);
    }

    function refresh() {
        if (!active)
            return;
        updateTargets();
        if (!moving)
            springs.forEach(spring => spring.snap());
        paint();
    }

    resources.connect(timeline, 'new-frame', () => {
        const now = GLib.get_monotonic_time();
        const dt = (now - lastTime) / 1e6;
        updateTargets();
        lastTime = now;
        if (open && !ready())
            return;
        const animated = moving.options.duration !== 0 && animationsEnabled(settings, shell);
        const speed = settings.get_double('animation-speed');
        let settled = true;
        for (const spring of springs) {
            if (animated)
                settled = spring.step(dt, speed) && settled;
            else
                spring.snap();
        }
        moving.elapsed += dt * 1000;
        const fade = animated
            ? clamp((moving.elapsed - moving.delay) / (open ? MOTION.fadeIn : MOTION.fadeOut), 0, 1)
            : 1;
        opacity = moving.from + ((open ? 255 : 0) - moving.from) * (1 - (1 - fade) ** 2);
        const glide = animated
            ? clamp((moving.elapsed - moving.delay) / (open ? MOTION.glideDuration : MOTION.fadeOut), 0, 1)
            : 1;
        const destination = open ? 0 : MOTION.shift * shell.scale;
        contentOffset = moving.offset + (destination - moving.offset) * (1 - (1 - glide) ** 3);
        paint();
        if (settled && fade === 1 && glide === 1)
            finish(true);
    });
    resources.connect(actor, 'notify::allocation', refresh);
    resources.connect(shell.panel, 'notify::allocation', refresh);
    resources.connect(settings, 'changed::inner-radius', refresh);
    resources.connect(settings, 'changed::outer-radius', refresh);
    resources.connect(owner, 'notify::mapped', () => {
        if (owner.mapped)
            refresh();
        else
            surface?.hide();
    });
    resources.add(() => {
        restoreGeometry();
        finish(!destroyed);
    });

    return {
        get open() {
            return open;
        },
        refresh,
        get closing() {
            return active && !open;
        },
        move(show, options = {}) {
            if (moving)
                finish(false);
            const fresh = !active;
            if (fresh) {
                active = true;
                actor.add_effect(mask);
                if (getCollapsedSize) {
                    updateTargets();
                    springs.forEach(spring => spring.snap());
                }
            }
            open = show;
            if (fresh && open)
                contentOffset = MOTION.shift * shell.scale;
            moving = {options, elapsed: 0, from: opacity, offset: contentOffset,
                delay: fresh && open ? MOTION.fadeDelay : 0};
            updateTargets();
            contentActor.opacity = Math.round(opacity);
            if (options.duration === 0 || !animationsEnabled(settings, shell)) {
                springs.forEach(spring => spring.snap());
                opacity = open ? 255 : 0;
                contentActor.opacity = opacity;
                contentOffset = 0;
                if (!open || ready()) {
                    paint();
                    finish(true);
                    return;
                }
                // A remapped actor may keep its old allocation without a new notification.
                // Apply the final contour on the first frame where it can be painted.
            }
            lastTime = GLib.get_monotonic_time();
            paint();
            timeline.start();
        },
        finishClosing() {
            if (moving && !open) {
                springs.forEach(spring => spring.snap());
                opacity = 0;
                paint();
                finish(true);
            }
        },
        reset() {
            if (moving)
                finish(false);
            restoreGeometry();
            open = false;
            opacity = 0;
            contentOffset = 0;
            for (const spring of springs) {
                spring.target = 0;
                spring.snap();
            }
        },
        markDestroyed() {
            destroyed = true;
        },
    };
}
