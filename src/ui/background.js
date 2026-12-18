// SPDX-License-Identifier: GPL-3.0-or-later
import Cairo from 'cairo';
import St from 'gi://St';

import {traceCorner} from '../geometry/corner.js';

export class Background {
    constructor() {
        this.actor = new St.DrawingArea({
            style_class: 'kara-background',
            reactive: false,
        });
        this.actor.connect('repaint', actor => {
            const cr = actor.get_context();
            try {
                cr.setAntialias(Cairo.Antialias.BEST);
                cr.setOperator(Cairo.Operator.CLEAR);
                cr.paint();
                if (!this.geometry)
                    return;

                cr.setOperator(Cairo.Operator.OVER);
                cr.translate(this.geometry.x - Math.floor(this.geometry.x), 0);
                traceCorner(cr, this.geometry);
                cr.setSourceRGB(0, 0, 0);
                cr.fill();
            } finally {
                cr.$dispose();
            }
        });
    }

    update(geometry) {
        const {x, y, width, height, top, side, inner} = geometry;
        const left = Math.floor(x);
        const canvasWidth = Math.ceil(x + width + top) - left;
        const canvasHeight = Math.ceil(height + side);
        const key = [x - left, width, height, top, side, inner].join(',');
        this.geometry = geometry;
        if (this.actor.x !== left || this.actor.y !== y)
            this.actor.set_position(left, y);
        this.actor.visible = height > 0;
        if (this.actor.width !== canvasWidth || this.actor.height !== canvasHeight)
            this.actor.set_size(canvasWidth, canvasHeight);
        if (this.key !== key) {
            this.key = key;
            this.actor.queue_repaint();
        }
    }
}
