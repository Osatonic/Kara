// SPDX-License-Identifier: GPL-3.0-or-later
import Cairo from 'cairo';
import St from 'gi://St';

export function displayCorner(right, bottom) {
    const actor = new St.DrawingArea({reactive: false, visible: false,
        style_class: 'kara-display-corner'});
    actor.connect('repaint', () => {
        const cr = actor.get_context();
        try {
            const [width, height] = actor.get_surface_size();
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            cr.setOperator(Cairo.Operator.OVER);
            cr.translate(right ? width : 0, bottom ? height : 0);
            cr.scale(right ? -width : width, bottom ? -height : height);
            cr.moveTo(0, 0);
            cr.lineTo(1, 0);
            cr.arcNegative(1, 1, 1, -Math.PI / 2, -Math.PI);
            cr.closePath();
            cr.setSourceRGB(0, 0, 0);
            cr.fill();
        } finally {
            cr.$dispose();
        }
    });
    return actor;
}
