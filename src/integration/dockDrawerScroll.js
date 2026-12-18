// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

import {MOTION, Spring, clamp} from '../animation/spring.js';
import {animationsEnabled} from '../ui/surfaceReveal.js';

const EDGE_TRAVEL = 24;

export function bindDrawerScroll(resources, shell, settings, viewport, grid) {
    const adjustment = viewport.vadjustment;
    const position = new Spring(MOTION.sizeDamping, true);
    const edge = new Spring();
    // The drawer can move between Overview and desktop chrome while its spring settles.
    const timeline = new Clutter.Timeline({actor: shell.stage, duration: 1000, repeat_count: -1});
    let lastTime = 0;
    let writing = false;

    const edgeLimit = () => EDGE_TRAVEL * shell.scale;
    const constrain = value => clamp(value, adjustment.lower,
        Math.max(adjustment.lower, adjustment.upper - adjustment.page_size));

    function resetPosition() {
        position.target = adjustment.value;
        position.snap();
    }

    function writePosition() {
        writing = true;
        try {
            adjustment.value = constrain(position.value);
        } finally {
            writing = false;
        }
    }

    function stop() {
        timeline.stop();
        resetPosition();
        edge.snap();
        grid.translation_y = 0;
    }

    resources.connect(adjustment, 'notify::value', () => {
        if (!writing)
            resetPosition();
    });
    resources.connect(timeline, 'new-frame', () => {
        const now = GLib.get_monotonic_time();
        const dt = (now - lastTime) / 1e6;
        lastTime = now;
        position.target = constrain(position.target);
        if (!animationsEnabled(settings, shell)) {
            position.snap();
            writePosition();
            stop();
            return;
        }

        const speed = settings.get_double('animation-speed');
        const positionDone = position.step(dt, speed);
        const edgeDone = edge.step(dt, speed);
        writePosition();
        const limit = edgeLimit();
        if (Math.abs(edge.value) > limit) {
            edge.value = clamp(edge.value, -limit, limit);
            edge.velocity = 0;
        }
        grid.translation_y = -edge.value;
        if (positionDone && edgeDone)
            timeline.stop();
    });
    resources.connect(viewport, 'scroll-event', (_, event) => {
        if (!viewport.reactive)
            return Clutter.EVENT_PROPAGATE;
        const direction = event.get_scroll_direction();
        const smooth = direction === Clutter.ScrollDirection.SMOOTH;
        const direct = smooth && event.get_scroll_source() !== Clutter.ScrollSource.WHEEL;
        const delta = smooth ? event.get_scroll_delta()[1] :
            Number(direction === Clutter.ScrollDirection.DOWN) - Number(direction === Clutter.ScrollDirection.UP);
        if (!delta || !adjustment.page_size)
            return Clutter.EVENT_PROPAGATE;
        if (event.get_flags() & Clutter.EventFlags.POINTER_EMULATED)
            return Clutter.EVENT_STOP;

        const animated = animationsEnabled(settings, shell);
        // Keep GNOME's scroll unit. Finger motion tracks the gesture while wheel steps ease toward it.
        const origin = direct || !animated ? adjustment.value : position.target;
        const requested = origin + delta * adjustment.page_size ** (2 / 3);
        position.target = constrain(requested);
        if (direct || !animated) {
            position.snap();
            writePosition();
        }
        if (!animated) {
            stop();
            return Clutter.EVENT_STOP;
        }

        const overflow = requested - position.target;
        if (overflow) {
            const limit = edgeLimit();
            const displacement = overflow * 0.45 * (1 - Math.abs(edge.value) / limit);
            if (direct) {
                edge.value = clamp(edge.value + displacement, -limit, limit);
                edge.velocity = 0;
                grid.translation_y = -edge.value;
            } else {
                // A wheel notch adds momentum, so the grid eases into the stretch.
                const frequency = Math.sqrt(MOTION.stiffness / MOTION.mass);
                const maxVelocity = 2.5 * limit * frequency;
                edge.velocity = clamp(edge.velocity + 1.6 * displacement * frequency,
                    -maxVelocity, maxVelocity);
            }
        }
        if ((!position.settled || !edge.settled || edge.value !== 0) && !timeline.is_playing()) {
            lastTime = GLib.get_monotonic_time();
            timeline.start();
        }
        return Clutter.EVENT_STOP;
    });
    resources.add(stop);
    resetPosition();
    return stop;
}
