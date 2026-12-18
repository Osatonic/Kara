// SPDX-License-Identifier: GPL-3.0-or-later
import Cairo from 'cairo';
import St from 'gi://St';

const FADE_DEPTH = 24;

export function bindDockGridFade(resources, viewport, grid, scale, padding) {
    const shade = new St.DrawingArea({reactive: false, visible: false});
    const panel = viewport.get_parent();
    panel.insert_child_above(shade, viewport);
    resources.add(() => shade.destroy());

    const adjustment = viewport.vadjustment;
    let top = false;
    let bottom = false;
    let inset = 0;
    let depth = 0;

    function paintEdge(cr, y, direction, width) {
        const ramp = new Cairo.LinearGradient(0, y, 0, y + direction * (inset + depth));
        ramp.addColorStopRGBA(0, 0, 0, 0, 1);
        ramp.addColorStopRGBA(inset / (inset + depth), 0, 0, 0, 1);
        ramp.addColorStopRGBA(1, 0, 0, 0, 0);
        cr.setSource(ramp);
        cr.rectangle(0, direction < 0 ? y - inset - depth : y, width, inset + depth);
        cr.fill();
    }

    resources.connect(shade, 'repaint', () => {
        const [width, height] = shade.get_surface_size();
        const cr = shade.get_context();
        try {
            cr.setOperator(Cairo.Operator.CLEAR);
            cr.paint();
            cr.setOperator(Cairo.Operator.OVER);
            if (top)
                paintEdge(cr, 0, 1, width);
            if (bottom)
                paintEdge(cr, height, -1, width);
        } finally {
            cr.$dispose();
        }
    });

    function syncGeometry() {
        const {x, y, width, height, translation_y: offset} = viewport;
        if (shade.x !== x || shade.y !== y)
            shade.set_position(x, y);
        if (shade.width !== width || shade.height !== height)
            shade.set_size(width, height);
        if (shade.translation_y !== offset)
            shade.translation_y = offset;
    }

    function syncEdges() {
        const showTop = adjustment.value > adjustment.lower + 0.1 || grid.translation_y < 0;
        const showBottom = adjustment.value < adjustment.upper - adjustment.page_size - 0.1 ||
            grid.translation_y > 0;
        const nextInset = padding * scale();
        const nextDepth = FADE_DEPTH * scale();
        if (showTop !== top || showBottom !== bottom || inset !== nextInset || depth !== nextDepth) {
            top = showTop;
            bottom = showBottom;
            inset = nextInset;
            depth = nextDepth;
            shade.queue_repaint();
        }
        shade.visible = top || bottom;
    }

    for (const signal of ['notify::value', 'notify::upper', 'notify::lower', 'notify::page-size'])
        resources.connect(adjustment, signal, syncEdges);
    resources.connect(grid, 'notify::translation-y', syncEdges);
    resources.connect(viewport, 'notify::allocation', syncGeometry);
    resources.connect(viewport, 'notify::translation-y', syncGeometry);
    return () => {
        syncGeometry();
        syncEdges();
    };
}
