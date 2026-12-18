// SPDX-License-Identifier: GPL-3.0-or-later
import GLib from 'gi://GLib';
import St from 'gi://St';

export function quickSettingsAccent(context) {
    const theme = context.get_theme();
    const slider = St.ThemeNode.new(context, null, theme, St.DrawingArea.$gtype,
        null, 'slider', null, '');
    const checked = St.ThemeNode.new(context, null, theme, St.Button.$gtype,
        null, 'quick-toggle', 'checked', '');
    const [found, fill] = slider.lookup_color('-barlevel-active-background-color', false);
    const sliderFill = found ? cssColor(fill) : '-st-accent-color';
    const tile = checked.get_background_color();
    return {
        fill: sliderFill,
        tileFill: tile.alpha === 255 ? cssColor(tile) : sliderFill,
        text: cssColor(checked.get_color('color')),
    };
}

function cssColor(color) {
    return `rgba(${color.red}, ${color.green}, ${color.blue}, ${color.alpha / 255})`;
}

export function bindCalendarAccent(resources, context, calendar) {
    if (!calendar)
        return;
    const styled = new Map();
    let idle = 0;
    function restore(day, state) {
        styled.delete(day);
        day.disconnect(state.destroy);
        if (day.style === state.applied)
            day.style = state.original;
    }
    function update() {
        const {fill, text} = quickSettingsAccent(context);
        for (const day of calendar.get_children()) {
            if (!day.has_style_class_name?.('calendar-day'))
                continue;
            const today = day.has_style_class_name('calendar-today');
            const selected = day.has_style_pseudo_class('selected');
            const old = styled.get(day);
            if (!today && !selected) {
                if (old)
                    restore(day, old);
                continue;
            }
            const original = old && day.style === old.applied ? old.original : day.style;
            const colors = today ? `background-color: ${fill}; color: ${text};` : '';
            const border = selected ? `border-color: ${today ? text : fill};` : '';
            const applied = `${original ? original.trimEnd().replace(/;?$/, ';') : ''} ${colors} ${border}`;
            if (old?.applied === applied && day.style === applied)
                continue;
            const destroy = old?.destroy ?? day.connect('destroy', () => styled.delete(day));
            styled.set(day, {original, applied, destroy});
            day.style = applied;
        }
    }
    function queueUpdate() {
        if (!idle) {
            idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                idle = 0;
                update();
                return GLib.SOURCE_REMOVE;
            });
        }
    }
    resources.connect(context, 'changed', queueUpdate);
    resources.connect(calendar, 'child-added', queueUpdate);
    resources.connect(calendar, 'selected-date-changed', queueUpdate);
    resources.add(() => {
        if (idle)
            GLib.Source.remove(idle);
        for (const [day, state] of styled)
            restore(day, state);
    });
    update();
}
