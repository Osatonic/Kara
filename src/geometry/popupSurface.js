// SPDX-License-Identifier: GPL-3.0-or-later
export function traceSurface(cr, {width, height, corner, start, end, side, docked}) {
    const right = start + width;
    const quarter = Math.PI / 2;
    cr.moveTo(0, 0);
    cr.lineTo(right + end, 0);
    if (end > 0)
        cr.arcNegative(right + end, end, end, -quarter, -Math.PI);
    if (docked) {
        cr.lineTo(right, height + side);
        if (side > 0)
            cr.arcNegative(right - side, height + side, side, 0, -quarter);
    } else {
        cr.lineTo(right, height - corner);
        if (corner > 0)
            cr.arc(right - corner, height - corner, corner, 0, quarter);
    }
    cr.lineTo(start + corner, height);
    if (corner > 0)
        cr.arc(start + corner, height - corner, corner, quarter, Math.PI);
    cr.lineTo(start, start);
    if (start > 0)
        cr.arcNegative(0, start, start, 0, -quarter);
    cr.closePath();
}
