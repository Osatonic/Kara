// SPDX-License-Identifier: GPL-3.0-or-later
import {displayCornerGeometry} from '../geometry/corner.js';
import {displayCorner} from '../ui/displayCorner.js';
import {roundedFullscreenMonitors} from './fullscreenCorners.js';

export class DisplayCorners {
    constructor(shell) {
        this.shell = shell;
        this.actors = new Map();
        this.coverage = new Map();
        this.clips = new WeakMap();
    }

    sync(options) {
        const {shell} = this;
        const monitors = shell.layout.monitors;
        const roundedFullscreen = roundedFullscreenMonitors(shell, options);
        const wanted = new Set();
        for (const monitor of monitors) {
            const fullscreen = shell.display.get_monitor_in_fullscreen(monitor.index);
            if (shell.session.isLocked || shell.session.isGreeter ||
                (fullscreen && !roundedFullscreen.has(monitor.index)))
                continue;

            const geometry = displayCornerGeometry(shell, monitor, options, fullscreen);
            for (const bottom of [false, true]) {
                const radius = bottom ? geometry.bottom : geometry.top;
                if (radius <= 0)
                    continue;
                for (const right of [false, true]) {
                    const key = `${monitor.index}:${bottom}:${right}`;
                    wanted.add(key);
                    let actor = this.actors.get(key);
                    if (!actor) {
                        actor = displayCorner(right, bottom);
                        this.actors.set(key, actor);
                        shell.layout.addTopChrome(actor);
                    }
                    const x = right ? monitor.x + monitor.width - radius : monitor.x;
                    const y = bottom ? geometry.bottomY - radius : geometry.topY;
                    if (actor.x !== x || actor.y !== y)
                        actor.set_position(x, y);
                    if (actor.width !== radius || actor.height !== radius)
                        actor.set_size(radius, radius);
                    if (right && !bottom)
                        this._syncUpperRight(actor);
                    else
                        actor.show();
                }
            }
        }
        for (const [key, actor] of this.actors) {
            if (!wanted.has(key)) {
                actor.destroy();
                this.actors.delete(key);
            }
        }
    }

    setCoverage(owner, rect = null) {
        if (rect)
            this.coverage.set(owner, rect);
        else
            this.coverage.delete(owner);
        const actor = this.actors.get(`${this.shell.monitor?.index}:false:true`);
        if (actor)
            this._syncUpperRight(actor);
    }

    bottomRadius(monitor) {
        return this.actors.get(`${monitor.index}:true:true`)?.height ?? 0;
    }

    _syncUpperRight(actor) {
        let covered = 0;
        for (const {left, top, right, height} of this.coverage.values()) {
            if (left <= actor.x && right >= actor.x + actor.width - 0.5 && Math.ceil(top) === actor.y)
                covered = Math.max(covered, top + height - actor.y);
        }
        // The visible tail continues the display corner below the moving menu.
        const clipped = covered > 0 && covered < actor.height;
        const key = clipped ? `${covered}:${actor.width}:${actor.height}` : null;
        if (this.clips.get(actor) !== key) {
            this.clips.set(actor, key);
            if (clipped)
                actor.set_clip(0, covered, actor.width, actor.height - covered);
            else if (actor.has_clip)
                actor.remove_clip();
        }
        actor.visible = covered < actor.height;
    }

    destroy() {
        for (const actor of this.actors.values())
            actor.destroy();
        this.actors.clear();
        this.coverage.clear();
    }
}
