// SPDX-License-Identifier: GPL-3.0-or-later
import {MOTION, clamp} from '../animation/spring.js';

export function bindLevelMotion(resources, level, canAnimate, requestFrame) {
    const fraction = () => level.value / Math.max(1, level.maximumValue);
    let displayed = fraction();
    let start = displayed;
    let target = displayed;
    let elapsed = 0;
    const update = () => {
        if (!canAnimate()) {
            displayed = target = fraction();
        } else if (target !== fraction()) {
            start = displayed;
            target = fraction();
            elapsed = 0;
            requestFrame();
        }
        level.queue_repaint();
    };
    resources.connect(level, 'notify::value', update);
    resources.connect(level, 'notify::maximum-value', update);
    resources.connect(level, 'notify::mapped', update);

    // The native Cairo renderer reads the displayed value only while it paints.
    let actual;
    resources.connect(level, 'repaint', () => {
        actual = level._value;
        if (canAnimate())
            level._value = clamp(displayed, 0, 1) * level.maximumValue;
    });
    const restore = level.connect_after('repaint', () => (level._value = actual));
    resources.add(() => {
        level.disconnect(restore);
        level.queue_repaint();
    });

    return {
        update,
        step(dt) {
            if (displayed === target)
                return false;
            elapsed += dt * 1000;
            const progress = canAnimate() ? clamp(elapsed / MOTION.levelDuration, 0, 1) : 1;
            displayed = progress === 1 ? target : start + (target - start) * (1 - (1 - progress) ** 2);
            level.queue_repaint();
            return displayed !== target;
        },
    };
}
