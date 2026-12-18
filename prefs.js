// SPDX-License-Identifier: GPL-3.0-or-later
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';

import {activationMode} from './src/core/activation.js';
import {innerRadius} from './src/core/appearance.js';
import {isConfigurableComponent} from './src/core/components.js';
import {migrateLegacySettings} from './src/core/settingsMigration.js';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class KaraPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        migrateLegacySettings(this);
        this._fillComponentsPage(window);
        this._fillBehaviorPage(window);
        this._fillAppearancePage(window);
        this._fillAboutPage(window);
    }

    _fillAppearancePage(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: _('Appearance'), icon_name: 'preferences-desktop-appearance-symbolic'});
        window.add(page);

        const group = title => {
            const section = new Adw.PreferencesGroup({title});
            page.add(section);
            return section;
        };
        const radius = (section, key, title, max = 64) => {
            const adjustment = new Gtk.Adjustment({
                lower: 0, upper: max, step_increment: 1, page_increment: 5,
            });
            const row = new Adw.SpinRow({title, adjustment, digits: 0});
            section.add(row);
            settings.bind(key, adjustment, 'value', Gio.SettingsBindFlags.DEFAULT);
            return row;
        };
        const surfaces = group(_('Shell surfaces'));
        surfaces.description = _('Turn off a surface to use the standard GNOME appearance and behavior.');
        for (const [key, title] of [
            ['style-date-menu', _('Date menu and calendar')],
            ['style-notification-banners', _('Notification banners')],
            ['desktop-dock-enabled', _('Desktop application dock')],
            ['style-overview-background', _('Black Overview background')],
            ['style-level-osd', _('Volume and brightness indicators')],
        ]) {
            const row = new Adw.SwitchRow({title});
            surfaces.add(row);
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        }
        const applicationGrid = new Adw.SwitchRow({
            title: _('Disable the application grid'),
            subtitle: _('Keep the Overview window picker and search available.'),
        });
        surfaces.add(applicationGrid);
        settings.bind('disable-application-grid', applicationGrid, 'active', Gio.SettingsBindFlags.DEFAULT);
        const edges = ['bottom', 'left', 'right'];
        const edge = new Adw.ComboRow({
            title: _('Volume and brightness indicator position'),
            model: Gtk.StringList.new([_('Bottom'), _('Left'), _('Right')]),
        });
        const syncEdge = () => edge.selected = edges.indexOf(settings.get_string('level-osd-edge'));
        syncEdge();
        const edgeHandler = settings.connect('changed::level-osd-edge', syncEdge);
        window.connect('close-request', () => {
            settings.disconnect(edgeHandler);
            return false;
        });
        edge.connect('notify::selected', () => {
            const value = edges[edge.selected];
            if (value && value !== settings.get_string('level-osd-edge'))
                settings.set_string('level-osd-edge', value);
        });
        settings.bind('style-level-osd', edge, 'sensitive', Gio.SettingsBindFlags.GET);
        surfaces.add(edge);

        const dock = group(_('Desktop application dock'));
        const appMenu = new Adw.ComboRow({
            title: _('Application menu'),
            subtitle: _('Choose what opens in Overview with a second upward swipe or the All Apps button.'),
            model: Gtk.StringList.new([_('Kara dock'), _('GNOME app grid')]),
        });
        dock.add(appMenu);
        const appMenuKey = 'dock-app-drawer';
        const syncAppMenu = () => appMenu.selected = settings.get_boolean(appMenuKey) ? 0 : 1;
        syncAppMenu();
        const appMenuHandler = settings.connect(`changed::${appMenuKey}`, syncAppMenu);
        window.connect('close-request', () => {
            settings.disconnect(appMenuHandler);
            return false;
        });
        appMenu.connect('notify::selected', () => {
            const useKara = appMenu.selected === 0;
            if (appMenu.selected < appMenu.model.get_n_items() &&
                useKara !== settings.get_boolean(appMenuKey))
                settings.set_boolean(appMenuKey, useKara);
        });
        settings.bind('disable-application-grid', appMenu, 'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN);
        const smartHide = new Adw.SwitchRow({
            title: _('Smart hide'),
            subtitle: _('When off, reveal the desktop dock only at the bottom edge.'),
        });
        dock.add(smartHide);
        settings.bind('dock-smart-hide', smartHide, 'active', Gio.SettingsBindFlags.DEFAULT);
        const sizes = [24, 32, 48, 64];
        const size = new Adw.ComboRow({
            title: _('Dock icon size'),
            model: Gtk.StringList.new(sizes.map(value => `${value} px`)),
        });
        const syncSize = () => {
            const value = settings.get_int('dock-icon-size');
            size.selected = sizes.findLastIndex(candidate => candidate <= value);
        };
        syncSize();
        size.connect('notify::selected', () => settings.set_int('dock-icon-size', sizes[size.selected]));
        dock.add(size);
        const showApps = new Adw.SwitchRow({title: _('Show the All Apps button')});
        dock.add(showApps);
        settings.bind('dock-show-applications', showApps, 'active', Gio.SettingsBindFlags.DEFAULT);
        settings.bind('disable-application-grid', showApps, 'sensitive',
            Gio.SettingsBindFlags.GET | Gio.SettingsBindFlags.INVERT_BOOLEAN);
        const showLabels = new Adw.SwitchRow({title: _('Show app names on hover')});
        dock.add(showLabels);
        settings.bind('dock-show-app-labels', showLabels, 'active', Gio.SettingsBindFlags.DEFAULT);

        innerRadius(settings);
        const shared = group(_('Shared corners'));
        radius(shared, 'inner-radius', _('Inner radius'));
        radius(shared, 'outer-radius', _('Concave radius'), 40);

        const display = group(_('Display corners'));
        const corners = new Adw.ComboRow({
            title: _('Screen corner rounding'),
            model: new Gtk.StringList({strings: [
                _('No rounding'), _('Top only'), _('Bottom only'), _('Top and bottom'),
            ]}),
        });
        display.add(corners);
        const topKey = 'display-top-corners';
        const bottomKey = 'display-bottom-corners';
        let syncing = false;
        const sync = () => {
            if (syncing)
                return;
            syncing = true;
            corners.selected = Number(settings.get_boolean(topKey)) +
                2 * Number(settings.get_boolean(bottomKey));
            syncing = false;
        };
        settings.connect(`changed::${topKey}`, sync);
        settings.connect(`changed::${bottomKey}`, sync);
        corners.connect('notify::selected', () => {
            if (syncing || corners.selected >= corners.model.get_n_items())
                return;
            syncing = true;
            settings.set_boolean(topKey, corners.selected === 1 || corners.selected === 3);
            settings.set_boolean(bottomKey, corners.selected === 2 || corners.selected === 3);
            syncing = false;
            sync();
        });
        sync();
        const fullscreenCorners = new Adw.SwitchRow({
            title: _('Round fullscreen and maximized windows'),
            subtitle: _('Match screen corners in fullscreen and in Overview previews. Recognized games and video players are excluded.'),
        });
        display.add(fullscreenCorners);
        settings.bind('display-fullscreen-corners', fullscreenCorners, 'active', Gio.SettingsBindFlags.DEFAULT);
        const exceptions = new Adw.EntryRow({
            title: _('Window exceptions: app IDs separated by commas'),
            text: settings.get_strv('fullscreen-corner-exceptions').join(', '),
            show_apply_button: true,
        });
        display.add(exceptions);
        settings.bind('display-fullscreen-corners', exceptions, 'sensitive', Gio.SettingsBindFlags.GET);
        exceptions.connect('apply', () => {
            const ids = [...new Set(exceptions.text.split(',').map(id => id.trim()).filter(Boolean))];
            settings.set_strv('fullscreen-corner-exceptions', ids);
        });
    }

    _fillAboutPage(window) {
        const page = new Adw.PreferencesPage({title: _('About'), icon_name: 'help-about-symbolic'});
        const group = new Adw.PreferencesGroup();
        page.add(group);
        window.add(page);

        addInfo(group, this.metadata.name, this.metadata['version-name']);
        addInfo(group, 'GNOME Shell', this.metadata['shell-version'].join(', '));
        addInfo(group, _('License'), 'GPL-3.0-or-later');
        addInfo(group, _('Components'), _('GNOME Shell Quick Settings and Adwaita.'));
        addLink(group, _('Kara repository'), this.metadata.url);
    }

    _fillComponentsPage(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: _('Components'), icon_name: 'view-grid-symbolic'});
        window.add(page);
        const groups = {
            sliders: new Adw.PreferencesGroup({
                title: _('Sliders'),
                description: _('Turn off a component to hide it only in Kara.'),
            }),
            quick: new Adw.PreferencesGroup({title: _('Quick Settings')}),
            actions: new Adw.PreferencesGroup({title: _('System actions')}),
        };
        for (const group of Object.values(groups))
            page.add(group);

        const components = {
            sliders: [
                ['volume-output', _('Output volume')],
                ['volume-input', _('Input volume')],
                ['brightness', _('Brightness')],
                ['keyboard-brightness', _('Keyboard brightness')],
            ],
            quick: [
                ['network', _('Wi-Fi and networks')],
                ['bluetooth', _('Bluetooth')],
                ['power-profiles', _('Power mode')],
                ['airplane-mode', _('Airplane mode')],
                ['dark-mode', _('Dark style')],
                ['do-not-disturb', _('Do not disturb')],
                ['auto-rotate', _('Auto-rotate')],
                ['night-light', _('Night Light')],
            ],
            actions: [
                ['system-screenshot', _('Screenshot')],
                ['system-settings', _('Settings')],
                ['system-lock', _('Lock Screen')],
            ],
        };
        const rows = new Map();
        const externalRows = new Map();
        let syncing = false;
        const addComponentRow = (group, id, title) => {
            const row = new Adw.SwitchRow({title, use_markup: false});
            group.add(row);
            row.connect('notify::active', () => {
                if (syncing)
                    return;
                const hidden = new Set(settings.get_strv('hidden-components'));
                if (row.active)
                    hidden.delete(id);
                else
                    hidden.add(id);
                settings.set_strv('hidden-components', [...hidden]);
            });
            return row;
        };
        for (const [category, items] of Object.entries(components)) {
            for (const [id, title] of items)
                rows.set(id, addComponentRow(groups[category], id, title));
        }

        const colorPicker = new Adw.SwitchRow({title: _('Color picker')});
        groups.actions.add(colorPicker);
        settings.bind('color-picker-enabled', colorPicker, 'active', Gio.SettingsBindFlags.DEFAULT);

        const sync = () => {
            syncing = true;
            const hidden = new Set(settings.get_strv('hidden-components'));
            for (const [id, row] of rows)
                row.active = !hidden.has(id);
            const available = new Map(settings.get_value('available-components').deep_unpack()
                .filter(([id]) => isConfigurableComponent(id) && !rows.has(id) && id !== 'color-picker'));
            const categories = settings.get_value('available-component-groups').deep_unpack();
            const groupFor = id => categories[id] === 'sliders' ? groups.sliders :
                categories[id] === 'actions' ? groups.actions : groups.quick;
            for (const [id, {group, row}] of externalRows) {
                if (!available.has(id) || group !== groupFor(id)) {
                    group.remove(row);
                    externalRows.delete(id);
                }
            }
            for (const [id, title] of available) {
                const group = groupFor(id);
                const row = externalRows.get(id)?.row ?? addComponentRow(group, id, title);
                externalRows.set(id, {group, row});
                row.title = title;
                row.active = !hidden.has(id);
            }
            syncing = false;
        };
        settings.connect('changed::hidden-components', sync);
        settings.connect('changed::available-components', sync);
        settings.connect('changed::available-component-groups', sync);
        sync();
    }

    _fillBehaviorPage(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: _('Behavior'), icon_name: 'preferences-system-symbolic'});
        const group = new Adw.PreferencesGroup();
        page.add(group);
        window.add(page);

        const modes = ['click', 'hover'];
        const mode = new Adw.ComboRow({
            title: _('Panel opening method'),
            model: new Gtk.StringList({strings: [_('Click'), _('Hover')]}),
        });
        const sync = () => (mode.selected = modes.indexOf(activationMode(settings)));
        sync();
        mode.connect('notify::selected', () => settings.set_string('panel-opening-method', modes[mode.selected]));
        settings.connect('changed::panel-opening-method', sync);
        group.add(mode);
        const close = new Adw.SwitchRow({title: _('Close when pointer leaves')});
        group.add(close);
        settings.bind('close-on-pointer-leave', close, 'active', Gio.SettingsBindFlags.DEFAULT);
        const topbarHover = new Adw.SwitchRow({title: _('Top bar hover highlight')});
        group.add(topbarHover);
        settings.bind('topbar-hover', topbarHover, 'active', Gio.SettingsBindFlags.DEFAULT);
    }
}

function addInfo(group, title, subtitle) {
    const row = new Adw.ActionRow({title, subtitle});
    group.add(row);
    return row;
}

function addLink(group, title, uri) {
    const row = addInfo(group, title, '');
    row.add_suffix(new Gtk.LinkButton({uri, label: _('Open'), valign: Gtk.Align.CENTER}));
}
