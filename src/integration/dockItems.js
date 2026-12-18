// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import {MOTION} from '../animation/spring.js';
import {Lifecycle} from '../core/lifecycle.js';

export function bindDockItems(resources, dash, canAnimate, resized, scale) {
    const box = dash._box;
    const nativeRedisplay = dash._redisplay;
    const animating = new Map();
    let pending = 0;
    let batch = null;

    function stop(item, complete) {
        const motion = animating.get(item);
        if (!motion)
            return;
        animating.delete(item);
        item.remove_transition('scale-x');
        item.remove_transition('scale-y');
        motion.child.remove_transition('opacity');
        motion.child.remove_transition('translation-y');
        motion.signals.clear();
        if (motion.out && complete) {
            motion.destroy();
        } else {
            item.scale_x = item.scale_y = 1;
            motion.child.opacity = 255;
            motion.child.translation_y = 0;
        }
        resized();
    }

    function animate(item, out, destroy = null) {
        if (animating.get(item)?.out)
            return;
        const child = item.child;
        const currentScale = item.scale_x;
        const currentOpacity = child?.opacity;
        const currentOffset = child?.translation_y;
        const distance = MOTION.shift * scale();
        stop(item, false);
        if (!child || !canAnimate()) {
            if (out)
                destroy();
            return;
        }
        const signals = new Lifecycle();
        animating.set(item, {signals, out, child, destroy});
        if (out) {
            item.animatingOut = true;
            child.opacity = currentOpacity;
            child.translation_y = currentOffset;
            child._delegate = null;
            child.reactive = false;
            item.hideLabel();
            child._menu?.close({animate: false});
        } else {
            child.opacity = 0;
            child.translation_y = distance;
        }
        // DashItemContainer sizes its slot from its scale. Animating a separate
        // fixed width leaves the unscaled icon sticking out of that slot.
        item.scale_x = item.scale_y = out ? currentScale : 0;
        signals.connect(item, 'notify::scale-x', resized);
        signals.connect(item, 'notify::allocation', resized);
        signals.connect(item, 'destroy', () => {
            animating.delete(item);
            signals.clear();
            resized();
        });
        const duration = out ? MOTION.fadeOut : MOTION.levelDuration;
        child.ease_property('translation-y', out ? distance : 0, {
            duration, mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
        child.ease_property('opacity', out ? 0 : 255, {
            duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        const target = out ? 0 : 1;
        item.ease({
            scale_x: target, scale_y: target, duration, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => stop(item, true),
        });
    }

    // Keep GNOME's favorites, running applications and drop logic. Only intercept
    // the item mutations made synchronously by the native redisplay.
    function redisplay() {
        const mutations = new Lifecycle();
        batch = mutations;
        try {
            const outgoing = new Set(box.get_children().filter(item => animating.get(item)?.out));
            if (outgoing.size) {
                const insert = box.insert_child_at_index;
                mutations.replace(box, 'insert_child_at_index', (child, index) => {
                    // Previously removed items still occupy a shrinking layout slot.
                    const children = box.get_children();
                    for (let i = 0; index >= 0 && i <= index && i < children.length; i++) {
                        if (outgoing.has(children[i]))
                            index++;
                    }
                    return insert.call(box, child, index);
                });
            }
            if (canAnimate()) {
                for (const item of box.get_children()) {
                    if (!item.child?.app || item.animatingOut)
                        continue;
                    const nativeDestroy = item.destroy.bind(item);
                    const remove = () => animate(item, true, nativeDestroy);
                    mutations.replace(item, 'destroy', remove);
                    mutations.replace(item, 'animateOutAndDestroy', remove);
                }
            }
            nativeRedisplay.call(dash);
        } finally {
            batch = null;
            mutations.clear();
            resized();
        }
    }

    resources.connect(box, 'child-added', (_, item) => {
        if (!batch || !item.child?.app || !canAnimate())
            return;
        const show = item.show;
        batch.replace(item, 'show', () => {
            show.call(item, false);
            animate(item, false);
        });
    });
    resources.replace(dash, '_queueRedisplay', () => {
        if (pending)
            return;
        pending = GLib.idle_add_once(GLib.PRIORITY_DEFAULT_IDLE, () => {
            pending = 0;
            redisplay();
        });
    });
    function finish() {
        for (const item of animating.keys())
            stop(item, true);
    }

    resources.add(() => {
        if (pending)
            GLib.Source.remove(pending);
        finish();
    });
    return finish;
}
