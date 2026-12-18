// SPDX-License-Identifier: GPL-3.0-or-later
import {clamp} from '../animation/spring.js';

export function corner(anchor, size) {
    const right = anchor.x + anchor.width;
    const width = clamp(size.width, 1, anchor.width);
    const height = clamp(size.height, 0, anchor.height);
    const inner = clamp(size.inner, 0, Math.min(width, height));
    const top = clamp(size.top, 0, Math.min(height - inner, anchor.width - width));
    const side = clamp(size.side, 0, Math.min(height, width - inner, anchor.height - height));
    return {x: right - width - top, y: anchor.y, width, height, top, side, inner};
}

// Stage-space hit test for the same circular arcs drawn by traceCorner().
export function containsCorner(shape, [x, y]) {
    const {width, height, inner, top, side} = shape;
    const dx = x - shape.x - top;
    const dy = y - shape.y;
    if (height <= 0 || dx < -top || dx >= width || dy < 0 || dy >= height + side)
        return false;
    if (dx < 0)
        return dy < top && Math.hypot(dx + top, dy - top) >= top;
    if (dy >= height)
        return dx >= width - side && Math.hypot(dx - width + side, dy - height - side) >= side;
    if (dx < inner && dy > height - inner)
        return Math.hypot(dx - inner, dy - height + inner) <= inner;
    return true;
}

export function traceCorner(cr, {width, height, inner, top, side}) {
    const right = top + width;
    const quarter = Math.PI / 2;
    cr.moveTo(0, 0);
    cr.lineTo(right, 0);
    cr.lineTo(right, height + side);
    if (side > 0)
        cr.arcNegative(right - side, height + side, side, 0, -quarter);
    cr.lineTo(top + inner, height);
    if (inner > 0)
        cr.arc(top + inner, height - inner, inner, quarter, Math.PI);
    cr.lineTo(top, top);
    if (top > 0)
        cr.arcNegative(0, top, top, 0, -quarter);
    cr.closePath();
}

export function displayCornerGeometry(shell, monitor, {topCorners, bottomCorners, outerRadius},
    fullscreen = false) {
    const panel = !fullscreen && monitor.index === shell.monitor?.index && shell.panel.mapped
        ? shell.panelRect : null;
    const bottomY = monitor.y + monitor.height;
    const topY = Math.min(bottomY, Math.max(monitor.y,
        panel ? Math.ceil(panel.y + panel.height) : monitor.y));
    const radius = Math.max(0, Math.floor(Math.min(outerRadius * shell.scale,
        monitor.width / 2, (bottomY - topY) / 2)));
    return {topY, bottomY, top: topCorners ? radius : 0, bottom: bottomCorners ? radius : 0};
}
