// SPDX-License-Identifier: GPL-3.0-or-later

export function dockRect(monitor, width, height) {
    width = Math.max(0, Math.min(monitor.width, Math.ceil(width)));
    height = Math.max(0, Math.min(monitor.height, Math.ceil(height)));
    return {
        x: monitor.x + Math.floor((monitor.width - width) / 2),
        y: monitor.y + monitor.height - height,
        width, height,
    };
}

export function intersects(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width &&
        a.y < b.y + b.height && b.y < a.y + a.height;
}

export function dockIntent({monitor, rect, pointer, window, blocked, held, hovered, smartHide = true}) {
    if (blocked || !rect.width || !rect.height)
        return 'hide';
    const [x, y] = pointer;
    const bottom = monitor.y + monitor.height;
    const inside = x >= rect.x && x < rect.x + rect.width && y < bottom;
    if (held || hovered || (inside && y >= bottom - 1))
        return 'hold';
    if (!smartHide)
        return 'hide';
    if (!window)
        return 'show';
    if (!intersects(rect, window))
        return 'show';
    const covered = Math.min(rect.x + rect.width, window.x + window.width) -
        Math.max(rect.x, window.x);
    return covered / rect.width >= 0.3 ? 'hide' : 'show';
}

export function dockPickBands({x, y, width, height, radius}) {
    if (width < 1 || height < 1)
        return [];
    const bands = [];
    const step = Math.max(1, radius / 8);
    for (let row = 0; row < radius; row += step) {
        const depth = radius - row;
        const inset = radius - Math.sqrt(radius * radius - depth * depth);
        bands.push({x1: x + inset, y1: y + row, x2: x + width - inset,
            y2: y + Math.min(row + step, radius)});
    }
    bands.push({x1: x, y1: y + radius, x2: x + width, y2: y + height});
    return bands;
}
