// SPDX-License-Identifier: GPL-3.0-or-later
import Gtk from 'gi://Gtk?version=3.0';
import AppIndicator from 'gi://AppIndicator3';

Gtk.init(null);
const indicator = AppIndicator.Indicator.new(
    'kara-test-app', 'applications-utilities-symbolic', AppIndicator.IndicatorCategory.APPLICATION_STATUS);
const menu = new Gtk.Menu();
const action = new Gtk.MenuItem({label: 'Edge test application action'});
action.connect('activate', () => print('EDGE TRAY ACTION'));
menu.append(action);
menu.show_all();
indicator.set_menu(menu);
indicator.set_status(AppIndicator.IndicatorStatus.ACTIVE);
Gtk.main();
