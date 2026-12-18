// SPDX-License-Identifier: GPL-3.0-or-later
import St from 'gi://St';

// Resolve selectors with Shell's theme engine, including compound pointer states.
export function checkSurfaceStyles(context) {
    const theme = context.get_theme();
    const node = (parent, type, classes, state = null, id = null) =>
        St.ThemeNode.new(context, parent, theme, type.$gtype, id, classes, state, '');
    const root = node(null, St.Widget, 'kara-root kara-keyboard-navigation');
    const panelMenu = node(null, St.Widget, 'kara-indicator-menu kara-date-menu kara-keyboard-navigation');
    const tray = node(null, St.Widget, 'kara-notification', null, 'notification-container');
    const panel = node(null, St.Widget, 'kara-topbar kara-topbar-hover', null, 'panel');
    const fill = style => {
        const shadowColor = style.get_box_shadow()?.color;
        return shadowColor?.alpha ? shadowColor.to_string() : style.get_background_color().to_string();
    };
    for (const [classes, clock] of [['panel-button', false], ['panel-button clock-display', true], ['', false]]) {
        for (const state of ['hover', 'active hover', 'checked focus hover']) {
            const button = node(panel, St.Button, `${classes} kara-topbar-hit`, `${state} kara-pointer-hover`);
            const style = clock ? node(button, St.Label, 'clock') : button;
            if (fill(style) !== '#1c1c1eff')
                throw new Error(`Top Bar ${classes} (${state}) changed its pointer color: ${fill(style)}`);
        }
        const button = node(panel, St.Button, classes, 'focus checked hover');
        if (fill(clock ? node(button, St.Label, 'clock') : button) !== '#00000000')
            throw new Error(`Top Bar ${classes} kept a fill without Kara pointer hover`);
    }

    const header = node(null, St.Button, 'kara-reopen', 'active focus hover');
    if (fill(header) !== '#00000000')
        throw new Error('Quick Settings hit area covered the panel indicators');

    const area = node(panelMenu, St.Widget, null, null, 'calendarArea');
    const calendar = node(area, St.Widget, 'calendar');
    for (const heading of ['calendar-month-label', 'calendar-day-heading']) {
        if (fill(node(calendar, St.Label, heading)) !== '#00000000')
            throw new Error('Calendar heading has a background: ' + heading);
    }

    const overview = node(null, St.Widget, 'kara-overview-background', null, 'overviewGroup');
    const thumbnails = node(overview, St.Widget, 'workspace-thumbnails');
    const folderDialog = node(overview, St.BoxLayout, 'app-folder-dialog');
    const folderHeader = node(folderDialog, St.BoxLayout, 'folder-name-container');
    const apps = node(overview, St.ScrollView, 'apps-scroll-view');
    for (const surface of [
        node(thumbnails, St.Widget, 'workspace-thumbnail'),
        node(overview, St.Entry, 'search-entry'),
        node(overview, St.BoxLayout, 'search-section-content'),
        node(apps, St.Button, 'overview-tile app-folder'),
        node(apps, St.Button, 'overview-tile app-folder', 'hover'),
        node(apps, St.Button, 'overview-tile', 'hover'),
        folderDialog,
        node(folderHeader, St.Entry, 'folder-name-entry', 'focus'),
        node(folderHeader, St.Button, 'icon-button', 'focus'),
    ]) {
        const color = surface.get_background_color().to_string();
        if (color !== '#1c1c1eff')
            throw new Error(`Overview surface had background ${color} instead of #1c1c1eff`);
    }

    const roles = [
        [node(root, St.Widget, 'kara-content'), 'kara-inactive quick-toggle'],
        [node(root, St.Widget, 'quick-toggle-menu'), 'popup-menu-item'],
        [panelMenu, 'popup-menu-item'],
        [node(panelMenu, St.Widget, null, null, 'calendarArea'), 'calendar-day'],
        [node(tray, St.Widget, 'notification-banner'), 'notification-button'],
    ];
    for (const [surface, role] of roles) {
        for (const [state, expected] of [
            ['hover', '#242426ff'], ['focus', '#303033ff'],
            ['active', '#3a3a3dff'], ['active hover', '#3a3a3dff'],
        ]) {
            const actual = node(surface, St.Button, role, state).get_background_color().to_string();
            if (actual !== expected)
                throw new Error(`${role} (${state}): expected ${expected}, got ${actual}`);
        }
    }
}
