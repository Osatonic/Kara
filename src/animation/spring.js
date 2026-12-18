// SPDX-License-Identifier: GPL-3.0-or-later
export const MOTION = Object.freeze({
    stiffness: 155, sizeDamping: 18, cornerDamping: 25, mass: 1,
    maxStep: 1 / 240, maxFrame: 0.25, restDistance: 0.25, restVelocity: 2,
    fadeOut: 160, fadeIn: 320, fadeDelay: 120, shift: 8, glideDuration: 400,
    levelDuration: 160, hoverRestDistance: 10, renderRoom: 1.045,
});

export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export class Spring {
    value = 0;
    velocity = 0;
    target = 0;

    constructor(damping = MOTION.sizeDamping, monotonic = false) {
        this.damping = damping;
        this.monotonic = monotonic;
    }

    snap() {
        this.value = this.target;
        this.velocity = 0;
    }

    get settled() {
        return Math.abs(this.value - this.target) < MOTION.restDistance &&
            Math.abs(this.velocity) < MOTION.restVelocity;
    }

    step(dt, speed = 1) {
        let remaining = clamp(dt, 0, MOTION.maxFrame) * speed;
        while (remaining > 0 && !this.settled) {
            const step = Math.min(remaining, MOTION.maxStep);
            const force = -MOTION.stiffness * (this.value - this.target) - this.damping * this.velocity;
            this.velocity += force / MOTION.mass * step;
            const next = this.value + this.velocity * step;
            if (this.monotonic) {
                const bounded = clamp(next, Math.min(this.value, this.target), Math.max(this.value, this.target));
                if (bounded !== next)
                    this.velocity = 0;
                this.value = bounded;
            } else {
                this.value = next;
            }
            remaining -= step;
        }

        if (!this.settled)
            return false;
        this.snap();
        return true;
    }
}
