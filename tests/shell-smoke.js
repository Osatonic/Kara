// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Button as PanelButton} from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {PopupMenuItem, PopupSubMenuMenuItem} from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getSystemSource, Notification} from 'resource:///org/gnome/shell/ui/messageTray.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import {QuickToggle} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {WorkspaceBackground} from 'resource:///org/gnome/shell/ui/workspace.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';
import {createTestWindow, disableHelperAutoExit, sleep, waitTestWindows} from 'resource:///org/gnome/shell/ui/scripting.js';

import {checkSurfaceStyles} from './surface-styles.js';

const UUID = 'kara@local';

function assert(condition, description) {
    if (!condition)
        throw new Error(description);
}

async function until(predicate, description) {
    for (let i = 0; i < 80; i++) {
        if (predicate())
            return;
        await sleep(35);
    }
    throw new Error(typeof description === 'function' ? description() : description);
}

export async function run() {
    // The GNOME helper may already have exited by the end of a long smoke run.
    await disableHelperAutoExit();
    const manager = Main.extensionManager;
    new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).set_boolean('enable-hot-corners', false);
    await until(() => manager.lookup(UUID), 'Extension was not discovered');
    const source = Main.panel.statusArea.quickSettings;
    const menu = source.menu;
    await until(() => source.mapped && source._system, 'Native Quick Settings never initialized');
    await until(() => !Main.layoutManager._startingUp, 'GNOME Shell did not finish starting');
    Main.overview.hide();
    await until(() => !Main.overview.visible && !Main.overview.animationInProgress,
        'GNOME Overview did not finish closing');
    const initial = [menu.open, menu.close, menu._boxPointer.setPosition, menu.actor.style,
        source._indicators.opacity, source.container.get_parent(), menu._setDimmed];
    const sizeFlags = () => ['min_width_set', 'natural_width_set', 'min_height_set', 'natural_height_set']
        .map(key => menu.actor[key]);
    const nativeSizeFlags = sizeFlags();
    const panel = Main.layoutManager.panelBox;
    const grid = menu._grid;
    const nativeOrder = grid.get_children();
    const nativeGridVisibility = nativeOrder.map(item => item.visible);
    const nativeSystemButtons = source._system._systemItem.child.get_children();
    const screenshotButton = nativeSystemButtons.find(button => button.icon_name === 'screenshooter-symbolic');
    const screenshotVisible = screenshotButton.visible;
    const entry = manager.lookup(UUID);

    const enable = async () => {
        assert(manager.enableExtension(UUID), 'Enable request rejected');
        await until(() => entry.stateObj?._controller?.state.value === 'collapsed',
            () => `Kara failed to collapse: extension=${entry.state}, ` +
                `controller=${entry.stateObj?._controller?.state.value}, error=${entry.error}`);
        return entry.stateObj._controller;
    };
    const disable = async () => {
        assert(manager.disableExtension(UUID), 'Disable request rejected');
        await until(() => !entry.stateObj?._controller, 'Disable did not finish');
    };

    const datePointer = Main.panel.statusArea.dateMenu.menu.actor;
    const nativeDateOpen = datePointer.open;
    const nativeBannerEase = Main.messageTray._bannerBin.ease;
    const nativeOsdShow = Main.osdWindowManager._showOsdWindow;

    const c = await enable();
    checkSurfaceStyles(St.ThemeContext.get_for_stage(global.stage));
    const settings = entry.stateObj.getSettings();
    // Dock-only preferences must not invalidate Quick Settings or cancel hover.
    const controllerOptions = c.options;
    const originalLabels = settings.get_user_value('dock-show-app-labels');
    settings.set_boolean('dock-show-app-labels', !settings.get_boolean('dock-show-app-labels'));
    assert(c.options === controllerOptions, 'Dock preference invalidated Quick Settings options');
    if (originalLabels)
        settings.set_value('dock-show-app-labels', originalLabels);
    else
        settings.reset('dock-show-app-labels');

    assert(settings.get_strv('hidden-components').length === 0,
        'Hidden component list must be empty by default');
    assert(nativeOrder.every(item => item.get_parent() === grid),
        'Kara changed native Quick Settings contents by default');
    const seat = global.stage.get_context().get_backend().get_default_seat();
    const pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);

    async function move(x, y) {
        pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
        await until(() => {
            const [actualX, actualY] = global.get_pointer();
            return Math.abs(actualX - x) < 3 && Math.abs(actualY - y) < 3;
        }, `Virtual pointer did not move to ${x}, ${y}`);
    }

    async function click(x, y, button = 1) {
        await move(x, y);
        await sleep(45);
        pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.PRESSED);
        await sleep(45);
        pointer.notify_button(GLib.get_monotonic_time(), button, Clutter.ButtonState.RELEASED);
    }

    async function key(symbol) {
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.PRESSED);
        await sleep(30);
        keyboard.notify_keyval(GLib.get_monotonic_time(), symbol, Clutter.KeyState.RELEASED);
    }

    const escape = () => key(Clutter.KEY_Escape);
    const clipboardText = () => new Promise(resolve =>
        St.Clipboard.get_default().get_text(St.ClipboardType.CLIPBOARD, (_clipboard, text) => resolve(text)));

    const fullscreenOnly = GLib.getenv('KARA_TEST_FULLSCREEN');
    if (fullscreenOnly || GLib.getenv('KARA_TEST_CONTEXTS'))
        await exerciseFullscreenCorners(c, settings, click);
    if (fullscreenOnly) {
        await disable();
        print('KARA SHELL SMOKE PASSED');
        return;
    }

    if (GLib.getenv('KARA_TEST_DOCK')) {
        await exerciseDock({settings, pointer, move, click, key, enable, disable});
        print('KARA SHELL SMOKE PASSED');
        return;
    }
    if (GLib.getenv('KARA_TEST_DRAWER')) {
        await exerciseDockDrawer(pointer, move, click, settings);
        await disable();
        print('KARA SHELL SMOKE PASSED');
        return;
    }

    if (GLib.getenv('KARA_TEST_SCROLL')) {
        const {x, y, width} = Main.layoutManager.primaryMonitor;
        await click(x + width - 14, y + 9);
        await until(() => c.state.value === 'expanded', 'Quick Settings did not open on the short monitor');
        assert(c.bounds.actualHeight > c.bounds.open.height, 'The viewport test needs a shorter monitor');
        await move(x + width - c.bounds.open.width + 5, y + c.bounds.trigger.height + 30);
        pointer.notify_discrete_scroll(GLib.get_monotonic_time(), Clutter.ScrollDirection.DOWN,
            Clutter.ScrollSource.WHEEL);
        await until(() => c.scroll > 0 && menu._boxPointer.y < c.bounds.trigger.height,
            'Viewport did not scroll the native menu');
        await disable();
        assert(!menu.isOpen && !global.stage.get_grab_actor() && menu.open === initial[0] &&
            !menu._boxPointer.has_clip, 'Native Quick Settings was not restored after scrolling');
        print('EDGE TEST: Quick Settings scroll and rollback on a short monitor');
        print('KARA SHELL SMOKE PASSED');
        return;
    }

    await exerciseDockDrawer(pointer, move, click, settings);
    await exerciseApplicationGrid(settings);
    if (GLib.getenv('KARA_TEST_APP_GRID')) {
        await disable();
        print('KARA SHELL SMOKE PASSED');
        return;
    }
    const inputSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.input-sources'});
    const desktopMonitor = Main.layoutManager.primaryMonitor;
    for (const [x, y] of [[desktopMonitor.x + 150, desktopMonitor.y + 180],
        [desktopMonitor.x + desktopMonitor.width - 30, desktopMonitor.y + desktopMonitor.height - 70]]) {
        await click(x, y, Clutter.BUTTON_SECONDARY);
        const findMenu = () => Main.layoutManager.uiGroup.get_children().find(actor =>
            actor.mapped && actor.has_style_class_name?.('kara-desktop-menu'));
        await until(findMenu, 'Right-click did not open the Kara desktop menu');
        const desktop = findMenu();
        if (!c.shell.reducedMotion && settings.get_boolean('animation-enabled')) {
            await until(() => desktop.has_clip, 'The desktop menu did not animate its contour');
            const surface = desktop.get_previous_sibling();
            assert(surface?.name === 'kara-desktop-menu-surface', 'Desktop menu lost its reveal surface');
            await until(() => surface.mapped && surface.height > desktop.height + 2,
                'Desktop menu did not overshoot its final height like the other panels');
        }
        await until(() => !desktop.has_clip && desktop.opacity === 255, 'Desktop menu did not settle');
        const [left, top] = desktop.get_transformed_position();
        const [pixel] = await new Shell.Screenshot().pick_color(Math.floor(left + desktop.width / 2),
            Math.floor(top + desktop.height / 2));
        assert(pixel.red === 0 && pixel.green === 0 && pixel.blue === 0,
            `Desktop menu background was ${pixel.to_string()}`);
        assert(left >= desktopMonitor.x && top >= desktopMonitor.y &&
            left + desktop.width <= desktopMonitor.x + desktopMonitor.width &&
            top + desktop.height <= desktopMonitor.y + desktopMonitor.height,
        'Desktop menu extended past the monitor edge');
        await capture('desktop-menu');
        await escape();
        await until(() => !desktop.visible && !global.stage.get_grab_actor(),
            'Escape did not close the desktop menu or release input');
    }

    const osd = Main.osdWindowManager;
    const monitorIndex = Main.layoutManager.primaryIndex;
    const osdWindow = osd._osdWindows[monitorIndex];
    const volumeIcon = Gio.ThemedIcon.new('audio-volume-high-symbolic');
    const brightnessIcon = Gio.ThemedIcon.new('display-brightness-symbolic');
    osd.showOne(monitorIndex, volumeIcon, 'Volume', 0.5, 1);
    if (!c.shell.reducedMotion && settings.get_boolean('animation-enabled')) {
        const box = osdWindow._hbox;
        await until(() => {
            if (!box.has_clip)
                return false;
            const [, , width, height] = box.get_clip();
            return width > 1 && height > 1 && width < box.width && height < box.height;
        }, 'Opening OSD never grew through an intermediate width and height');
    }
    await until(() => osdWindow.mapped && osdWindow._hbox.opacity > 0,
        'Volume OSD did not appear');
    settings.set_boolean('animation-enabled', true);
    await sleep(450);
    const sharedLevel = osdWindow._level;
    const trackWidth = sharedLevel.width;
    osd.showOne(monitorIndex, brightnessIcon, 'Brightness', 0.75, 1);
    assert(osdWindow._level === sharedLevel && sharedLevel.width === trackWidth &&
        !sharedLevel.get_transition('opacity') && sharedLevel.translation_y === 0 &&
        osdWindow._hbox.get_children().every(child => child === osdWindow._icon ||
            !child.get_transition('translation-y')), 'Switching moved or replaced the OSD track');
    assert(osdWindow.visible && osdWindow._icon.gicon.equal(brightnessIcon),
        'Brightness did not replace volume immediately');
    osd.showOne(monitorIndex, volumeIcon, 'Volume', 0.25, 1);
    assert(osdWindow.visible && osdWindow._icon.gicon.equal(volumeIcon),
        'Rapid reversal did not show the latest OSD');
    if (!c.shell.reducedMotion) {
        await sleep(200);
        osd.hideAll();
        await until(() => osdWindow.visible && osdWindow._hbox.opacity < 250,
            'OSD did not begin fading');
        await until(() => osdWindow._hbox.has_clip &&
            osdWindow._hbox.get_clip()[2] < osdWindow._hbox.width,
        'OSD contour did not shrink during close');
        const fadingOpacity = osdWindow._hbox.opacity;
        osd.showOne(monitorIndex, volumeIcon, 'Volume', 0.6, 1);
        assert(osdWindow.visible && osdWindow._hbox.opacity === fadingOpacity,
            'Reopening OSD jumped to a different opacity');
        await until(() => osdWindow.visible && osdWindow._hbox.opacity === 255,
            'Interrupted OSD did not recover');
    }
    osd.hideAll();
    await until(() => !osdWindow.visible, 'Switched OSD did not close');

    const levelParent = sharedLevel.get_parent();
    const osdMonitor = Main.layoutManager.monitors[monitorIndex];
    for (const edge of ['left', 'right']) {
        settings.set_string('level-osd-edge', edge);
        osd.showOne(monitorIndex, volumeIcon, 'Volume', 0.5, 1);
        const box = osdWindow._hbox;
        const edgePosition = () => {
            const [x] = box.get_transformed_position();
            return edge === 'left' ? x : x + box.width - osdMonitor.width;
        };
        await until(() => box.mapped && box.opacity === 255 &&
            Math.abs(edgePosition() - osdMonitor.x) <= 1, `OSD did not align to the ${edge} edge`);
        const [, y] = box.get_transformed_position();
        const [, iconY] = osdWindow._icon.get_transformed_position();
        const [, trackY] = sharedLevel.get_parent().get_transformed_position();
        assert(box.height > box.width && sharedLevel.rotation_angle_z === -90 &&
            sharedLevel.translation_y === sharedLevel.width && iconY > trackY &&
            Math.abs(y + box.height / 2 - osdMonitor.y - osdMonitor.height / 2) <= 1,
        'Side OSD did not center its vertical track above the icon');
        osd.showOne(monitorIndex, brightnessIcon, 'Brightness', 0.8, 1);
        assert(osdWindow._level === sharedLevel && sharedLevel.rotation_angle_z === -90,
            'Switching to brightness changed the side OSD track');
        await capture(`osd-${edge}`);
        osd.hideAll();
        await until(() => !osdWindow.visible, 'Side OSD did not close');
        assert(sharedLevel.get_parent() === levelParent && sharedLevel.rotation_angle_z === 0 &&
            box.translation_x === 0 && box.orientation === Clutter.Orientation.HORIZONTAL,
        'Closing side OSD left changes on the native controls');
    }
    settings.reset('level-osd-edge');

    const datePopup = Main.panel.statusArea.dateMenu.menu;
    const tray = Main.messageTray;
    for (const button of [Clutter.BUTTON_PRIMARY, Clutter.BUTTON_SECONDARY]) {
        const notice = new Notification({source: getSystemSource(), title: 'Kara banner probe'});
        let activated = false;
        notice.connect('activated', () => activated = true);
        notice.source.addNotification(notice);
        await until(() => tray._banner?.notification === notice && tray._bannerBin.opacity === 255,
            'Notification banner did not appear');
        const banner = tray._banner;
        assert(banner._header?.closeButton && !banner._header.closeButton.visible,
            'Kara banner still displayed its close button');
        const scale = c.shell.scale;
        const expectedWidth = Math.min(450 * scale,
            Math.max(scale, (Math.floor(c.shell.monitor.width / scale) - 48) * scale));
        assert(banner.get_theme_node().get_width() === expectedWidth &&
            banner.width >= expectedWidth && banner.width <= c.shell.monitor.width,
        `Notification banner width ${banner.width} did not match theme width ${expectedWidth}`);
        const [x, y] = banner.get_transformed_position();
        await click(x + banner.width / 2, y + banner.height / 2, button);
        await until(() => !tray.visible, 'Clicking a notification did not close the banner');
        assert(activated === (button === Clutter.BUTTON_PRIMARY) && !datePopup.isOpen,
            'Notification click invoked the wrong action');
    }

    datePopup.open();
    await until(() => datePointer.mapped && datePointer.has_style_class_name('kara-date-menu'),
        'Kara calendar did not open for the settings test');
    settings.set_boolean('style-date-menu', false);
    await until(() => datePointer.open === nativeDateOpen &&
        !datePointer.has_style_class_name('kara-date-menu') && !datePointer.has_clip,
    'Disabling the calendar style left Kara patches or clipping');
    assert(menu.open !== initial[0] && tray._bannerBin.ease !== nativeBannerEase,
        'Turning off the calendar also disabled Quick Settings or banners');

    datePopup.close({animate: false});
    datePopup.open({animate: false});
    assert(datePopup.isOpen && !datePointer.has_style_class_name('kara-indicator-menu'),
        'Stock calendar did not open after switching off Kara styling');

    settings.set_boolean('style-level-osd', false);
    assert(osd._showOsdWindow === nativeOsdShow, 'OSD manager did not return to GNOME');
    osd.showOne(monitorIndex, brightnessIcon, 'Brightness', 0.75, 1);
    assert(osdWindow.visible && !osdWindow._hbox.has_style_class_name('kara-level-osd'),
        'GNOME brightness OSD was still suppressed by the open calendar');
    osd.hideAll();
    await until(() => !osdWindow.visible, 'Stock OSD did not close');
    datePopup.close({animate: false});

    const stockSource = getSystemSource();
    const stockNotice = new Notification({source: stockSource, title: 'Kara stock notification probe'});
    stockSource.addNotification(stockNotice);
    await until(() => tray._banner?.notification === stockNotice &&
        tray._bannerBin.has_style_class_name('kara-notification'), 'Kara notification did not open');
    settings.set_boolean('style-notification-banners', false);
    assert(tray._banner._header.closeButton.visible, 'Stock banner did not get its close button back');
    assert(tray._bannerBin.ease === nativeBannerEase && !tray._bannerBin.has_clip &&
        !tray._bannerBin.has_style_class_name('kara-notification'),
    'Switching off Kara notification banners left styling, clipping or an animation patch');
    stockNotice.destroy();
    await until(() => !tray.visible, 'Notification did not close after switching to GNOME');

    settings.set_boolean('style-date-menu', true);
    settings.set_boolean('style-notification-banners', true);
    settings.set_boolean('style-level-osd', true);
    assert(datePointer.has_style_class_name('kara-date-menu') &&
        tray._bannerBin.ease !== nativeBannerEase && osd._showOsdWindow !== nativeOsdShow,
    'Re-enabling surface switches did not restore Kara bindings');
    print('KARA SURFACE SWITCHES PASSED');

    const dateButton = Main.panel.statusArea.dateMenu;
    const dateHover = () => dateButton.has_style_pseudo_class('kara-pointer-hover');
    const [dateX, dateY] = dateButton.get_transformed_position();
    const [dateWidth, dateHeight] = dateButton.get_transformed_size();
    const center = [dateX + dateWidth / 2, dateY + dateHeight / 2];
    await move(...center);
    await until(dateHover, 'Date button did not highlight');
    const effectsBefore = dateButton.get_effects().length;
    pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.PRESSED);
    await sleep(70);
    assert(dateHover() && dateButton.get_effects().length === effectsBefore,
        'Holding a button cleared the hover or added a press effect');
    const monitorArea = Main.layoutManager.primaryMonitor;
    await move(monitorArea.x + 30, monitorArea.y + 120);
    await until(() => !dateHover(), 'Hover persisted after leaving with the button held');
    pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.RELEASED);
    if (datePopup.isOpen)
        datePopup.close({animate: false});
    await until(() => !datePointer.visible, 'Calendar did not close after hover test');
    print('KARA TOP BAR HOVER PASSED');


    inputSettings.set_value('sources', new GLib.Variant('a(ss)', [['xkb', 'us'], ['xkb', 'ru']]));
    const keyboardIndicator = Main.panel.statusArea.keyboard;
    await until(() => keyboardIndicator.mapped, 'Keyboard indicator did not appear');
    const probeIndicator = new PanelButton(0.5, 'Test tray');
    probeIndicator.add_child(new St.Icon({icon_name: 'color-select-symbolic'}));
    const probeItem = new PopupMenuItem('Test tray action');
    probeIndicator.menu.addMenuItem(probeItem);
    Main.panel.addToStatusArea('edge-test-tray', probeIndicator);
    let activated = false;
    probeItem.connect('activate', () => (activated = true));
    await until(() => probeIndicator.mapped && probeIndicator.has_allocation(),
        'Test panel button was not allocated');
    const [trayX, trayY] = probeIndicator.get_transformed_position();
    const trayCenter = [trayX + probeIndicator.width / 2, trayY + probeIndicator.height / 2];
    await move(...trayCenter);
    await until(() => probeIndicator.has_style_class_name('kara-topbar-hit'),
        'The visible panel button did not highlight');
    const cover = new St.Widget({reactive: true, x: trayX, y: trayY,
        width: probeIndicator.width, height: probeIndicator.height});
    Main.layoutManager.addTopChrome(cover);
    await until(() => cover.mapped && cover.has_allocation(), 'Panel overlay did not map');
    await move(trayCenter[0] + 2, trayCenter[1]);
    await until(() => !probeIndicator.has_style_class_name('kara-topbar-hit'),
        'A panel button covered by a reactive actor remained highlighted');
    cover.destroy();
    const atPanelEdge = actor => {
        const [, y] = actor.get_transformed_position();
        const [, panelY] = panel.get_transformed_position();
        const [, height] = panel.get_transformed_size();
        return Math.abs(y - panelY - height) < 1;
    };
    for (const indicator of [keyboardIndicator, probeIndicator]) {
        const popup = indicator.menu;
        await until(() => popup.actor.has_style_class_name('kara-indicator-menu'),
            'Panel indicator did not receive Kara styling');
        popup.open();
        await until(() => popup.actor.mapped && popup.actor.has_clip, 'Panel menu did not reveal');
        await until(() => popup.actor.has_allocation() && atPanelEdge(popup.actor),
            'Opening popup was detached from the panel');
        await until(() => !popup.actor.has_clip, 'Reveal clip was not released');
        assert(atPanelEdge(popup.actor), 'Expanded popup moved away from the panel');
        popup.actor.grab_key_focus();
        await key(Clutter.KEY_Down);
        if (indicator === probeIndicator) {
            await key(Clutter.KEY_Return);
            await until(() => activated, 'Tray action did not activate from keyboard');
            popup.open();
        }
        await escape();
        await until(() => !popup.isOpen, 'Escape did not close panel menu');
        await until(() => popup.actor.mapped && popup.actor.has_clip,
            'Closing popup did not shrink');
        assert(atPanelEdge(popup.actor), 'Closing popup moved away from the panel');
        await until(() => !popup.actor.visible, 'Closing popup left its surface mapped');
    }

    const popup = probeIndicator.menu;
    popup.open();
    await until(() => popup.box.opacity === 255 && !popup.actor.has_clip,
        'Popup content did not finish appearing');
    const [hoverX, hoverY] = probeItem.get_transformed_position();
    await move(hoverX + 15, hoverY + probeItem.height / 2);
    await until(() => probeItem.hover && probeItem.get_theme_node().get_background_color().red === 0x24,
        'Pointer hover did not use the panel color');
    await move(hoverX + 15, hoverY - 4);
    await until(() => !probeItem.hover && probeItem.get_theme_node().get_background_color().alpha === 0,
        'Pointer leave kept the row highlighted');
    await key(Clutter.KEY_Down);
    probeItem.grab_key_focus();
    await until(() => probeItem.get_theme_node().get_background_color().red === 0x30,
        'Keyboard focus was not highlighted');
    const focusNode = probeItem.get_theme_node();
    assert(focusNode.get_outline_width() === 0 && !focusNode.get_box_shadow(),
        'Popup keyboard focus still draws an outline');
    const [itemX] = probeItem.get_transformed_position();
    const [popupX] = popup.actor.get_transformed_position();
    assert(itemX > popupX + 5 && itemX + probeItem.width < popupX + popup.actor.width - 5,
        'Popup highlight reaches the edge of the surface');
    await capture('indicator-focus');
    popup.close();
    await until(() => popup.actor.has_clip && popup.box.opacity < 240 && popup.box.opacity > 0,
        'Popup did not enter the closing transition');
    const closingOpacity = popup.box.opacity;
    const closingClip = popup.actor.get_clip();
    popup.open();
    assert(popup.box.opacity === closingOpacity && popup.actor.get_clip().every((v, i) => v === closingClip[i]),
        'Reversing the popup reset its content or geometry');
    await until(() => popup.box.opacity === 255 && !popup.actor.has_clip,
        'Reopened popup did not reach its final state');
    popup.close();
    await until(() => !popup.actor.visible, 'Reopened popup did not close');

    const monitor = Main.layoutManager.primaryMonitor;
    const cornerAt = bottom => c.displayCorners.actors.get(`${monitor.index}:${bottom}:false`);
    const upperRight = () => c.displayCorners.actors.get(`${monitor.index}:false:true`);
    await until(() => cornerAt(false)?.visible && cornerAt(true)?.visible, 'Display corners did not show');
    const [, panelY] = panel.get_transformed_position();
    const [, panelHeight] = panel.get_transformed_size();
    assert(cornerAt(false).y === Math.ceil(panelY + panelHeight), 'Upper corner attached to the wrong edge');
    for (const secondary of Main.layoutManager.monitors.filter(item => item !== monitor)) {
        const top = c.displayCorners.actors.get(`${secondary.index}:false:false`);
        assert(top?.x === secondary.x && top.y === secondary.y,
            'Secondary monitor corners did not attach to its screen edge');
    }
    settings.set_int('outer-radius', 14);
    await until(() => [cornerAt(true), cornerAt(false), upperRight()]
        .every(actor => actor?.width === Math.floor(14 * c.shell.scale)),
    'Display corners did not follow the shared radius');
    assert(cornerAt(true).y + cornerAt(true).height === monitor.y + monitor.height,
        'Lower corner detached from the monitor edge');
    settings.set_boolean('display-top-corners', false);
    await until(() => !cornerAt(false) && cornerAt(true)?.visible, 'Upper corner could not be hidden independently');
    settings.reset('display-top-corners');

    const edgeIndicator = new PanelButton(0, 'Test edge menu');
    edgeIndicator.add_child(new St.Icon({icon_name: 'color-select-symbolic'}));
    edgeIndicator.menu.addMenuItem(new PopupMenuItem('Test edge action with a wide label'));
    Main.panel.addToStatusArea('edge-test-docked', edgeIndicator, 0, 'right');
    await until(() => edgeIndicator.mapped && edgeIndicator.has_allocation() &&
        upperRight()?.visible, 'Edge menu or upper-right corner was not ready');
    const edgePopup = edgeIndicator.menu;
    edgePopup.open();
    await until(() => edgePopup.actor.mapped && !edgePopup.actor.has_clip && !upperRight()?.visible,
        'Edge popup did not join the upper-right display corner');
    const [edgeX] = edgePopup.actor.get_transformed_position();
    assert(atPanelEdge(edgePopup.actor) &&
        Math.abs(edgeX + edgePopup.actor.width - monitor.x - monitor.width) < 1,
    'Edge popup did not reach both display edges');
    await until(() => edgePopup.actor.get_previous_sibling()?.height - edgePopup.actor.height ===
        Math.ceil(14 * c.shell.scale), 'Docked popup did not use the shared concave radius');
    edgePopup.close();
    await until(() => !edgePopup.actor.visible && upperRight()?.visible,
        'Closing the edge popup did not uncover the display corner');
    edgeIndicator.destroy();
    settings.reset('outer-radius');

    const submenu = new PopupSubMenuMenuItem('Servers');
    submenu.menu.addMenuItem(new PopupMenuItem('Test server'));
    popup.addMenuItem(submenu);
    popup.open({animate: false});
    submenu.menu.open({animate: false});
    await until(() => submenu.menu.actor.mapped, 'Nested tray menu did not open');
    const subColor = submenu.menu.actor.get_theme_node().get_background_color();
    assert(subColor.red === 0 && subColor.green === 0 && subColor.blue === 0 && subColor.alpha === 255,
        'Nested tray menu does not have the black surface');
    settings.set_int('inner-radius', 5);
    await until(() => popup.actor.get_effects().some(effect => effect.key?.endsWith(',' + 5 * c.shell.scale)),
        () => 'Context radius did not update while open: ' +
            popup.actor.get_effects().map(effect => effect.key).join(' | '));
    popup.close({animate: false});
    submenu.destroy();
    settings.reset('inner-radius');

    if (GLib.getenv('KARA_COLOR_PICKER_PATH')) {
        const uuid = 'color-picker@tuberry';
        assert(manager.enableExtension(uuid), 'Could not enable the installed Color Picker');
        await until(() => manager.lookup(uuid)?.stateObj, 'Color Picker failed to load');
        manager.lookup(uuid).stateObj.getSettings().set_boolean('enable-systray', true);
        await until(() => Main.panel.statusArea[uuid]?.menu?.actor, 'Color Picker tray menu missing');
        const {menu: pickerMenu} = Main.panel.statusArea[uuid];
        await until(() => pickerMenu.actor.has_style_class_name('kara-indicator-menu'),
            'Color Picker tray menu not styled');
        pickerMenu.open();
        await until(() => pickerMenu.actor.has_clip, 'Color Picker tray menu did not animate');
        await escape();
        await until(() => !pickerMenu.isOpen, 'Color Picker tray menu did not close');
        manager.disableExtension(uuid);
        print('EDGE TEST: installed Color Picker tray menu passed');
    }

    if (GLib.getenv('KARA_APPINDICATOR_PATH')) {
        const uuid = 'appindicatorsupport@rgcjonas.gmail.com';
        assert(manager.enableExtension(uuid), 'Could not enable AppIndicator');
        const fixturePath = Gio.File.new_for_uri(import.meta.url).get_parent()
            .get_child('tray-fixture.js').get_path();
        const app = Gio.Subprocess.new(['gjs', '-m', fixturePath], Gio.SubprocessFlags.STDOUT_PIPE);
        const output = new Gio.DataInputStream({base_stream: app.get_stdout_pipe()});
        try {
            const findTray = () => Object.values(Main.panel.statusArea).find(indicator =>
                indicator?.menu?._getMenuItems?.().some(item => item.label?.text === 'Edge test application action'));
            await until(findTray, 'AppIndicator did not create the application menu');
            const {menu: tray} = findTray();
            assert(tray.actor.has_style_class_name('kara-indicator-menu'), 'AppIndicator menu not styled');
            tray.open();
            await until(() => tray.actor.has_clip, 'AppIndicator menu did not reveal');
            await until(() => !tray.actor.has_clip, 'AppIndicator reveal did not finish');
            tray.actor.grab_key_focus();
            await key(Clutter.KEY_Down);
            await key(Clutter.KEY_Return);
            await until(() => !tray.isOpen, 'AppIndicator activation did not close its menu');
            const result = await new Promise((resolve, reject) =>
                output.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, task) => {
                    try {
                        resolve(stream.read_line_finish_utf8(task)[0]);
                    } catch (error) {
                        reject(error);
                    }
                }));
            assert(result === 'EDGE TRAY ACTION', 'AppIndicator did not invoke the application action');
            tray.open();
            await escape();
            await until(() => !tray.isOpen, 'Escape did not close AppIndicator menu');
            print('EDGE TEST: real AppIndicator extension with GTK test tray application passed');
        } finally {
            app.force_exit();
            manager.disableExtension(uuid);
        }
    }

    const externalProbe = new QuickToggle({
        title: 'External probe',
        accessible_name: 'External Probe',
        toggleMode: true,
    });
    menu.addItem(externalProbe);
    await until(() => externalProbe.get_parent() === grid, 'Dynamic native button was not added');
    await until(() => settings.get_value('available-components').deep_unpack()
        .some(([id, title]) => id === 'extension:external-probe' && title === 'External Probe'),
    'Dynamic button was not added to the component settings list');
    const externalVisible = externalProbe.visible;
    settings.set_strv('hidden-components', ['extension:external-probe']);
    await until(() => externalProbe.get_parent() !== grid,
        'User-selected dynamic button was not hidden in Kara');
    assert(externalProbe.visible === externalVisible,
        'Kara changed the native visibility state of the selected button');
    grid.remove_child(externalProbe);
    await until(() => !externalProbe.get_parent(),
        'External removal was undone for a button hidden by Kara');
    settings.set_strv('hidden-components', []);
    await sleep(100);
    assert(!externalProbe.get_parent(), 'A removed extension button was restored by Kara');
    await until(() => !settings.get_value('available-components').deep_unpack()
        .some(([id]) => id === 'extension:external-probe'),
    'Removed dynamic button remained in the component settings list');
    externalProbe.destroy();

    const destroyedProbe = new QuickToggle({title: 'Destroyed probe', accessible_name: 'Destroyed probe'});
    menu.addItem(destroyedProbe);
    settings.set_strv('hidden-components', ['extension:destroyed-probe']);
    await until(() => destroyedProbe.get_parent() !== grid, 'Destroy probe was not parked');
    destroyedProbe.destroy();
    await until(() => !settings.get_value('available-components').deep_unpack()
        .some(([id]) => id === 'extension:destroyed-probe'),
    'Destroyed hidden component stayed in the catalog');
    settings.set_strv('hidden-components', []);

    const dynamicProbe = new QuickToggle({
        title: 'Dynamic probe',
        accessible_name: 'Dynamic Probe',
        toggleMode: true,
    });
    menu.addItem(dynamicProbe);
    await until(() => dynamicProbe.get_parent() === grid, 'Dynamic button addition was not tracked');
    grid.remove_child(dynamicProbe);
    await until(() => !grid.contains(dynamicProbe), 'Dynamic button removal was not tracked');
    dynamicProbe.destroy();

    const m = Main.layoutManager.primaryMonitor;
    const right = m.x + m.width;
    assert(settings.get_string('background-color') === '#000000' &&
        settings.get_string('panel-opening-method') === 'click' &&
        !settings.get_boolean('color-picker-enabled'), 'Unexpected appearance or behavior defaults');
    assert(!c.background.actor.visible, 'Collapsed contour should leave the panel clear');
    settings.set_string('appearance-mode', 'glass');
    settings.set_string('background-color', '#0f0f11');
    settings.set_double('background-opacity', 0.3);
    const row = source._system._systemItem.child;
    const extraAction = new St.Button({accessible_name: 'External action'});
    row.add_child(extraAction);
    settings.set_boolean('color-picker-enabled', true);
    const settingsButton = nativeSystemButtons.find(button => button._settingsApp !== undefined);
    const lockButton = nativeSystemButtons.find(button => button.icon_name === 'system-lock-screen-symbolic');
    const powerButton = nativeSystemButtons.find(button => button.icon_name === 'system-shutdown-symbolic');
    const group = [c.shell.colorPickerButton, screenshotButton, settingsButton, lockButton, powerButton];
    await until(() => group.every((button, i) => row.get_children().slice(-5)[i] === button),
        'System button order was incorrect');
    assert(settingsButton.visible && group[0].visible, 'Settings and picker did not coexist');
    for (const [id, button] of [['system-settings', settingsButton], ['system-lock', lockButton],
        ['system-screenshot', screenshotButton]]) {
        settings.set_strv('hidden-components', [id]);
        await until(() => button.get_parent() !== row, id + ' did not release its slot');
        settings.set_strv('hidden-components', []);
        await until(() => group.every((item, i) => row.get_children().slice(-5)[i] === item),
            id + ' did not return to its slot');
    }
    settings.set_strv('hidden-components', ['system-power']);
    await sleep(100);
    assert(powerButton.get_parent() === row, 'Kara hid the native power action');
    settings.set_strv('hidden-components', []);
    assert(extraAction.get_next_sibling() === group[0], 'External action did not precede the managed group');
    settings.set_strv('hidden-components', ['system-settings']);
    await until(() => settingsButton.get_parent() !== row, 'Settings did not park');
    settingsButton.hide();
    settings.set_strv('hidden-components', []);
    await until(() => settingsButton.get_parent() === row, 'Settings did not return');
    assert(!settingsButton.visible, 'Kara overrode an external hide');
    settingsButton.show();
    extraAction.destroy();

    const samples = [];
    for (const monitor of Main.layoutManager.monitors) {
        const [w, h] = [monitor.width, monitor.height];
        const x = monitor.x + Math.floor(w / 2);
        const y = monitor.y + Math.floor(h / 2);
        const colors = [monitor.index === 0 ? '#345678' : '#c85c24',
            monitor.index === 0 ? '#397a48' : '#5d38b1'];
        for (const [sampleX, sampleY, color] of [[x, y, colors[0]],
            [monitor.x + w - 2, monitor.y + h - 2, colors[1]]]) {
            const target = new St.Widget({style: `background-color: ${color};`,
                x: sampleX - 12, y: sampleY - 12, width: 14, height: 14});
            Main.layoutManager.addTopChrome(target);
            samples.push({x: sampleX, y: sampleY, color, target, monitor});
        }
    }
    const picker = c.shell.colorPicker;
    const cursorTracker = global.backend.get_cursor_tracker();
    const hasCursor = () => {
        const sprite = cursorTracker.get_sprite();
        return !!sprite && (sprite.get_width() > 1 || sprite.get_height() > 1);
    };
    const previewHex = () => '#' + Array.from(picker.preview(0, 0),
        value => value.toString(16).padStart(2, '0')).join('');
    for (const {x, y, color, monitor} of samples) {
        await move(x, y);
        const hadCursor = hasCursor();
        c.shell.colorPickerButton.emit('clicked', null);
        await until(() => picker.preview, 'Loupe did not display pixels');
        await until(() => !hasCursor(), 'The native cursor covered the square reticle');
        assert(previewHex() === color, `Central loupe cell was ${previewHex()}, expected ${color}`);
        assert(picker.code.text === color, 'HEX footer disagreed with the sampled pixel');
        assert(picker.panel.width === picker.panel.height &&
            picker.footer.y + picker.footer.height === picker.panel.height, 'HEX footer enlarged the square');
        assert(Math.abs(picker.panel.x + picker.panel.width / 2 - x) <= 2 &&
            Math.abs(picker.panel.y + (picker.footer.y + 3) / 2 - y) <= 2,
        'The pointer was not centered in the grid above the HEX footer');
        if (x < monitor.x + monitor.width - 80) {
            await sleep(100);
            await capture('color-picker');
            const screenshot = new Shell.Screenshot();
            const [loupeX, loupeY] = picker.loupe.get_transformed_position();
            const centerX = Math.round(loupeX + picker.loupe.width / 2);
            const centerY = Math.round(loupeY + (picker.footer.y + 3) / 2);
            for (const [dx, dy] of [[-5, 0], [5, 0], [0, -5], [0, 5]]) {
                const [reticle] = await screenshot.pick_color(centerX + dx, centerY + dy);
                assert(reticle.red === 255 && reticle.green === 255 && reticle.blue === 255,
                    `Reticle edge (${dx}, ${dy}) did not fill its cell: ${reticle.to_string()}`);
            }
            assert(Math.abs(picker.code.y + picker.code.height / 2 - picker.footer.height / 2) <= 1,
                'The HEX label was not vertically centered');
        }
        await click(x, y);
        await until(() => !picker.actor.visible, 'Picker did not close');
        assert(await clipboardText() === color, 'Picker copied the wrong color');
        assert(!global.stage.get_grab_actor(), 'Picker left an input grab');
        await until(() => hasCursor() === hadCursor,
            'Picking a color did not restore the native cursor');
    }
    const hadCursor = hasCursor();
    c.shell.colorPickerButton.emit('clicked', null);
    await until(() => picker.preview, 'Picker did not reopen');
    await move(samples[0].x, samples[0].y);
    await until(() => previewHex() === samples[0].color, 'The square did not track the moving pointer');
    assert(!hasCursor(), 'Moving the picker brought back the native cursor');
    await escape();
    await until(() => !picker.actor.visible, 'Escape did not dismiss the picker');
    await until(() => hasCursor() === hadCursor, 'Escape did not restore the native cursor');
    assert(await clipboardText() === samples.at(-1).color && !global.stage.get_grab_actor(),
        'Escape modified the clipboard or retained the grab');
    await move(m.x + 100, m.y + 100);
    for (const {target} of samples)
        target.destroy();
    settings.set_boolean('color-picker-enabled', false);
    await until(() => !c.shell.colorPickerButton?.visible, 'Disabled color picker button remained visible');
    await until(() => {
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, right - 14, m.y + 9);
        return picked && source.contains(picked);
    }, 'Native trigger was not pickable at the screen edge');
    await move(right - 14, m.y + 9);
    await until(() => source.has_style_pseudo_class('hover'), 'Native trigger did not receive hover');
    await sleep(200);
    assert(!menu.isOpen, 'Click-only activation also opened on hover');
    assert(source.has_style_pseudo_class('kara-pointer-hover'), 'Quick Settings did not highlight under the pointer');
    await capture('collapsed');
    source.grab_key_focus();
    await until(() => global.stage.get_key_focus() === source,
        'Native trigger lost keyboard focus');
    global.stage.set_key_focus(null);
    const overlappingFrames = [];
    const cornerFrames = c.timeline.connect('new-frame', () => {
        const height = c.background.geometry.height;
        const actor = upperRight();
        if (height > 0 && actor?.visible &&
            (!actor.has_clip || Math.abs(actor.get_clip()[1] - height) > 0.5))
            overlappingFrames.push(height);
    });
    await click(right - 14, m.y + 9);
    await until(() => c.state.value === 'expanded', 'Click did not open the native menu');
    c.timeline.disconnect(cornerFrames);
    assert(!overlappingFrames.length, 'Quick Settings overlapped the display corner during opening');
    assert(menu.isOpen && menu.actor.mapped, 'Original menu is not mapped');
    assert(!c.timeline.is_playing(), 'Timeline kept running at rest');
    assert(!upperRight()?.visible, 'Expanded Quick Settings overlaid the upper-right display corner');
    const sliderProbe = new Slider(0.2);
    sliderProbe.set_position(20, c.bounds.trigger.height + 4);
    sliderProbe.set_size(100, 20);
    menu.actor.add_child(sliderProbe);
    const controls = source._brightness.quickSettingsItems;
    controls.push({slider: sliderProbe});
    c.shell.syncSliders();
    controls.pop();
    let paintedValue = 0.2;
    sliderProbe.connect('repaint', () => (paintedValue = sliderProbe.value));
    sliderProbe.value = 0.85;
    assert(sliderProbe.value === 0.85, 'The actual slider value was delayed');
    await until(() => paintedValue > 0.2 && paintedValue < 0.85, 'No intermediate slider painting');
    sliderProbe.emit('drag-begin');
    sliderProbe.value = 0.4;
    await until(() => paintedValue === 0.4, 'Dragging did not immediately paint the actual value');
    sliderProbe.emit('drag-end');
    sliderProbe.hide();
    const shape = c.background.geometry;
    for (const y of [shape.y + 5, shape.y + shape.height - 7]) {
        const [sample] = await new Shell.Screenshot().pick_color(
            Math.round(right - 100), Math.floor(y));
        assert(sample.red === 0 && sample.green === 0 && sample.blue === 0,
            'Rendered menu was not black with legacy appearance preferences');
    }
    {
        assert(shape.top === 22 * c.shell.scale && shape.side === 22 * c.shell.scale &&
            shape.inner === 32 * c.shell.scale, 'Expanded contour has the wrong radii');
        const probe = new St.Widget({style: 'background-color: #ff00ff;'});
        const left = Math.round(shape.x + shape.top);
        const bottom = Math.floor(shape.y + shape.height);
        probe.set_position(left - menu.actor.x, bottom - menu.actor.y - 12);
        probe.set_size(48, 12);
        menu.actor.add_child(probe);
        try {
            const screenshot = new Shell.Screenshot();
            await sleep(100);
            const [outside] = await screenshot.pick_color(left + 2, bottom - 3);
            const [inside] = await screenshot.pick_color(left + 36, bottom - 3);
            assert(!(outside.red === 255 && outside.blue === 255),
                'Content leaked through the rounded corner');
            assert(inside.red === 255 && inside.green === 0 && inside.blue === 255,
                'Contour mask hid content inside the panel');
        } finally {
            probe.destroy();
        }
    }
    const power = source._system;
    const {powerToggle} = power._systemItem;
    const desktop = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
    const realBattery = powerToggle.visible;
    const nativeTitle = powerToggle.title;
    if (!realBattery) {
        powerToggle.title = '67%';
        powerToggle.show();
    }
    try {
        for (const native of [false, true]) {
            desktop.set_boolean('show-battery-percentage', native);
            for (const expanded of [false, true]) {
                settings.set_strv('hidden-components', expanded ? [] : ['system-battery']);
                await until(() => powerToggle.get_parent() === row &&
                    power._percentageLabel.visible === native,
                'Legacy visibility setting changed the native battery control');
            }
        }
    } finally {
        if (!realBattery) {
            powerToggle.hide();
            powerToggle.title = nativeTitle;
        }
    }
    print(`EDGE TEST: independent percentage settings (${realBattery ? 'native battery' : 'battery fixture'})`);
    await capture('expanded');
    if (GLib.getenv('KARA_SECOND_MONITOR'))
        assert(Main.layoutManager.monitors.length === 2, 'The second virtual monitor was not attached');
    const systemButtons = power._systemItem.child.get_children().filter(actor =>
        actor.has_style_class_name?.('icon-button'));
    assert(systemButtons.length >= 3 && screenshotButton.visible === screenshotVisible &&
        screenshotButton.get_parent() === power._systemItem.child,
    'Screenshot button lost native visibility or ownership');
    assert(Main.screenshotUI, 'Shell screenshot UI was removed');
    const slider = source._volumeOutput.quickSettingsItems[0];
    const styleProbe = new QuickToggle({title: 'Style probe', toggleMode: true});
    menu.addItem(styleProbe);
    try {
        const styleButtons = [...systemButtons, slider._iconButton, slider._menuButton, styleProbe];
        await until(() => styleButtons.every(button => button.has_style_class_name('kara-inactive')),
            'Quick Settings buttons did not receive inactive Kara styling');
        for (const button of styleButtons) {
            const background = () => {
                const {red, green, blue} = button.get_theme_node().get_background_color();
                return (red << 16) | (green << 8) | blue;
            };
            const pseudo = button.get_style_pseudo_class();
            try {
                assert(background() === 0x1c1c1e, `Inactive button has the wrong fill: ${button}`);
                button.add_style_pseudo_class('hover');
                assert(background() === 0x242426, `Hovered button has the wrong fill: ${button}`);
                if (button === styleProbe) {
                    button.remove_style_pseudo_class('hover');
                    button.reactive = false;
                    assert(!button.has_style_class_name('kara-inactive'),
                        'Disabled control kept the normal Kara text and fill');
                    button.reactive = true;
                    button.checked = true;
                    assert(background() !== 0x1c1c1e, 'Checked toggle is indistinguishable from inactive');

                    // ChromaLeon writes its selected accent as a literal into the
                    // active Shell theme. Verify Kara leaves that native
                    // checked styling in control instead of repainting it blue.
                    const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
                    const path = `${GLib.get_tmp_dir()}/kara-accent-${GLib.get_monotonic_time()}.css`;
                    const stylesheet = Gio.File.new_for_path(path);
                    GLib.file_set_contents(path,
                        '.quick-toggle:checked { background-color: #6837bf; color: #ffffff; }\n' +
                        '.quick-toggle:checked:hover { background-color: #7547c8; }');
                    theme.load_stylesheet(stylesheet);
                    try {
                        assert(background() === 0x6837bf,
                            'Checked toggle overrode the active theme accent color');
                        button.add_style_pseudo_class('hover');
                        assert(background() === 0x7547c8,
                            'Hovered checked toggle overrode the active theme accent color');
                    } finally {
                        button.remove_style_pseudo_class('hover');
                        theme.unload_stylesheet(stylesheet);
                        stylesheet.delete(null);
                    }
                }
            } finally {
                button.set_style_pseudo_class(pseudo);
            }
        }
    } finally {
        styleProbe.destroy();
    }
    assert(nativeOrder.every((item, i) => item.get_parent() === grid &&
        item.visible === nativeGridVisibility[i]),
    'Native buttons were hidden or changed by Kara by default');
    menu.actor.grab_key_focus();
    await key(Clutter.KEY_Down);
    await until(() => {
        const focus = global.stage.get_key_focus();
        return focus && focus !== menu.actor && menu.actor.contains(focus);
    }, 'Keyboard navigation did not reach a native control');
    const panelBottom = () => panel.get_transformed_position()[1] + panel.get_transformed_size()[1];
    const anchored = () => {
        const shape = c.background.geometry;
        const bottom = panelBottom();
        const panelRight = panel.get_transformed_position()[0] + panel.get_transformed_size()[0];
        return shape.y === bottom && c.background.actor.y === bottom &&
            Math.abs(shape.x + shape.width + shape.top - panelRight) < 0.01;
    };
    assert(anchored(), 'Expanded contour drifted from the panel edge');
    assert(menu._boxPointer.get_transformed_position()[1] === panelBottom(),
        'Native popup content did not start at the panel edge');
    panel.translation_x = -17;
    panel.translation_y = 9.5;
    await until(anchored, 'Menu did not follow a translated panel');
    panel.translation_x = 0;
    panel.translation_y = 0;
    await until(anchored, 'Menu did not return with the panel');

    const originalHeight = panel.get_transformed_size()[1];
    panel.set_height(originalHeight + 12);
    await until(() => panel.get_transformed_size()[1] !== originalHeight && anchored(),
        'Menu did not follow a panel height change');
    panel.set_height(-1);
    await until(() => panel.get_transformed_size()[1] === originalHeight && anchored(),
        'Menu did not return after restoring the panel height');
    assert(global.stage.get_grab_actor() === menu.actor, 'Native modal grab was lost');

    const wifi = source._network._wirelessToggle;
    const bluetooth = source._bluetooth.quickSettingsItems[0];
    const powerProfiles = source._powerProfiles.quickSettingsItems[0];
    const shutdown = systemButtons.find(button => button.icon_name === 'system-shutdown-symbolic');
    const wifiVisible = wifi.visible;
    settings.set_strv('hidden-components', ['network']);
    await until(() => wifi.get_parent() !== grid, 'Wi-Fi was not hidden through the component setting');
    assert(wifi.visible === wifiVisible, 'Hiding Wi-Fi changed its native visibility');
    settings.set_strv('hidden-components', []);
    await until(() => wifi.get_parent() === grid, 'Cleared component setting did not restore Wi-Fi');
    const rgb = ({red, green, blue}) => (red << 16) | (green << 8) | blue;
    for (const [name, item] of [
        ['wifi', wifi], ['bluetooth', bluetooth], ['power-profiles', powerProfiles], ['shutdown', shutdown],
    ]) {
        const visible = item.visible;
        // Use the native Bluetooth submenu even on hosts without an available adapter.
        item.show();
        const submenu = item.menu;
        const beforeOpen = c.background.geometry.height;
        assert(submenu.open({animate: false}), `Could not open native ${name} submenu`);
        await until(() => submenu.actor.mapped && submenu.actor.height > 0, `${name} submenu has no allocation`);
        if (name === 'wifi') {
            await until(() => c.background.geometry.height > beforeOpen &&
                c.background.geometry.height < c.bounds.open.height,
            'Wi-Fi submenu did not expand through an intermediate height');
        }
        await until(() => !c.resizing, 'Submenu height did not settle');
        await sleep(160);
        const [subX, subY] = submenu.actor.get_transformed_position();
        assert(subX >= menu.actor.x && subY > m.y, `${name} submenu placement is invalid`);
        const fill = submenu.box.get_theme_node().get_background_color();
        assert(rgb(fill) === 0x1c1c1e && fill.alpha === 255, `${name} submenu has the wrong fill`);
        assert(!menu._dimEffect.enabled, 'Opening a submenu dimmed the primary button colors');
        if (item !== shutdown) {
            const previous = item.checked;
            const context = St.ThemeContext.get_for_stage(global.stage);
            const checkedTile = St.ThemeNode.new(context, null, context.get_theme(),
                St.Button.$gtype, null, 'quick-toggle', 'checked', '');
            const slider = St.ThemeNode.new(context, null, context.get_theme(),
                St.DrawingArea.$gtype, null, 'slider', null, '');
            const tileFill = checkedTile.get_background_color();
            const accent = tileFill.alpha === 255 ? tileFill :
                slider.get_color('-barlevel-active-background-color');
            try {
                for (const checked of [false, true, false]) {
                    item.checked = checked;
                    const node = submenu._headerIcon.get_theme_node();
                    const expected = checked ? rgb(accent) : 0xffffff;
                    assert(rgb(node.get_color('color')) === expected,
                        name + ' submenu header has the wrong color for checked=' + checked);
                }
            } finally {
                item.checked = previous;
            }
        }
        if (name === 'wifi') {
            const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
            const file = Gio.File.new_for_path(`/tmp/kara-header-accent-${GLib.get_monotonic_time()}.css`);
            GLib.file_set_contents(file.get_path(), '.quick-toggle:checked { background-color: #8844aa; }');
            const wasChecked = item.checked;
            try {
                item.checked = true;
                theme.load_stylesheet(file);
                await until(() => rgb(submenu._headerIcon.get_theme_node().get_color('color')) === 0x8844aa,
                    'Header icon did not follow the custom accent while enabled');
            } finally {
                theme.unload_stylesheet(file);
                file.delete(null);
                item.checked = wasChecked;
            }
            const a = new PopupMenuItem('Hover probe one');
            const b = new PopupMenuItem('Hover probe two');
            submenu.addMenuItem(a, 0);
            submenu.addMenuItem(b, 1);
            await until(() => a.has_allocation() && b.has_allocation(), 'Wi-Fi hover probes were not laid out');
            const moveTo = row => {
                const [x, y] = row.get_transformed_position();
                return move(x + row.width / 2, y + row.height / 2);
            };
            for (const [oldRow, nextRow] of [[b, a], [a, b], [b, a]]) {
                await moveTo(nextRow);
                await until(() => nextRow.hover && !oldRow.hover, 'Wi-Fi row did not receive hover');
                assert(rgb(nextRow.get_theme_node().get_background_color()) === 0x242426 &&
                    oldRow.get_theme_node().get_background_color().alpha === 0 &&
                    nextRow.get_theme_node().get_transition_duration() === 0,
                'Wi-Fi hover left an extra highlight or used the wrong color');
            }
            const [, , arrow] = wifi.child.get_children();
            const arrowBase = rgb(arrow.get_theme_node().get_background_color());
            await moveTo(arrow);
            await until(() => arrow.has_style_pseudo_class('hover'), () => {
                const [x, y] = global.get_pointer();
                const [ax, ay] = arrow.get_transformed_position();
                const [aw, ah] = arrow.get_transformed_size();
                const hit = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                return `Wi-Fi arrow did not receive hover while its submenu was open ` +
                    `(submenu=${submenu.isOpen}, menu=${menu.isOpen}, visible=${arrow.visible}, ` +
                    `mapped=${arrow.mapped}, reactive=${arrow.reactive}, hover=${arrow.hover}, ` +
                    `pseudo=${arrow.has_style_pseudo_class('hover')}, track=${arrow.track_hover}, pointer=${x},${y}, ` +
                    `arrow=${ax},${ay},${aw},${ah}, hit=${hit?.toString?.()})`;
            });
            const arrowHover = arrow.get_theme_node();
            const arrowHoverColor = arrowHover.get_background_color();
            assert(submenu.isOpen && menu.isOpen && !arrowHover.get_background_image() &&
                arrowHoverColor.alpha === 255 &&
                (arrow.checked ? rgb(arrowHoverColor) !== arrowBase : rgb(arrowHoverColor) === 0x242426),
            'Wi-Fi arrow lost its solid hover color while the submenu was open');
            await moveTo(a);
            await until(() => !arrow.has_style_pseudo_class('hover'),
                'Wi-Fi arrow stayed highlighted after moving back into the submenu');
            await move(right - 14, m.y + 9);
            a.destroy();
            b.destroy();
            await until(() => !c.resizing, 'Wi-Fi hover probes did not release their space');
        }
        await capture(`submenu-${name}`);
        const beforeClose = c.background.geometry.height;
        await escape();
        await until(() => !submenu.isOpen && menu.isOpen,
            'Escape did not close submenu first');
        if (name === 'wifi') {
            await until(() => c.background.geometry.height < beforeClose &&
                c.background.geometry.height > c.bounds.open.height && submenu.actor.mapped,
            'Wi-Fi submenu and outer contour did not shrink together');
            assert(Math.abs(submenu.actor.height -
                (c.background.geometry.height - c.bounds.baseHeight)) < 1,
            'Submenu and panel used different heights during closing');
            const {value, velocity} = c.springs.height;
            assert(submenu.open({animate: false}), 'Could not reverse the closing submenu');
            assert(c.springs.height.value === value && c.springs.height.velocity === velocity,
                'Reversing the submenu discarded height or velocity');
            assert(submenu.close({animate: false}), 'Could not close the reversed submenu');
        }
        await until(() => !c.resizing && !submenu.actor.mapped, 'Submenu and panel did not finish closing together');

        if (item !== shutdown) {
            const [body, divider, arrow] = item.child.get_children();
            assert(divider.get_preferred_width(-1)[1] === 0, `${name} divider still takes up space`);
            if (item.checked)
                assert(rgb(body.get_theme_node().get_background_color()) ===
                    rgb(arrow.get_theme_node().get_background_color()),
                `${name} active button and arrow do not have one solid fill`);
            for (const button of [body, arrow]) {
                const base = rgb(button.get_theme_node().get_background_color());
                button.add_style_pseudo_class('hover');
                const hover = button.get_theme_node();
                const color = hover.get_background_color();
                assert(!hover.get_background_image() && color.alpha === 255 &&
                    (button.checked ? rgb(color) !== base : rgb(color) === 0x242426),
                `${name} did not use a solid lighter hover color`);
                button.remove_style_pseudo_class('hover');
            }
        }
        item.visible = visible;
    }

    settings.set_boolean('close-on-escape', false);
    await sleep(50);
    await escape();
    assert(menu.isOpen, 'Escape ignored the setting');
    settings.set_boolean('close-on-outside-click', false);
    await sleep(50);
    await click(m.x + 30, m.y + 120);
    assert(menu.isOpen, 'Outside click ignored the setting');
    settings.set_boolean('close-on-outside-click', true);
    await sleep(50);
    await click(m.x + 30, m.y + 120);
    await until(() => c.state.value === 'collapsed', 'Outside click did not close');
    assert(!global.stage.get_grab_actor(), 'Modal grab leaked on close');

    settings.set_string('panel-opening-method', 'hover');
    settings.set_int('hover-open-delay', 30);
    settings.set_int('hover-close-delay', 30);
    await move(right - 14, m.y + 9);
    await until(() => c.state.value === 'expanded', 'Hover activation failed');
    await move(m.x + 30, m.y + 120);
    await until(() => c.state.value === 'collapsed',
        `Hover close failed (inside=${c.shell.isInIsland([m.x + 30, m.y + 120])}, ` +
        `close=${c.options.closeOnLeave}, trigger=${c._overTrigger([m.x + 30, m.y + 120])}, ` +
        `pressed=${c.pointerPressed}, dragging=${c.shell.dragging}, action=${c.hoverAction})`);

    settings.set_boolean('close-on-pointer-leave', false);
    await move(right - 14, m.y + 9);
    await until(() => c.state.value === 'expanded', 'Hover mode did not reopen');
    await move(m.x + 30, m.y + 120);
    await sleep(180);
    assert(menu.isOpen, 'Pointer-leave setting closed the menu while disabled');
    menu.close();
    await until(() => c.state.value === 'collapsed', 'Hover menu did not close');

    settings.set_string('panel-opening-method', 'click');
    settings.set_boolean('close-on-pointer-leave', false);
    await click(right - 14, m.y + 9);
    await until(() => c.state.value === 'expanded', 'Click activation failed with pointer-close disabled');
    await move(m.x + 30, m.y + 120);
    await sleep(180);
    assert(menu.isOpen, 'Click mode closed on pointer leave while the option was disabled');
    settings.set_boolean('close-on-pointer-leave', true);
    await until(() => c.state.value === 'collapsed',
        `Pointer-leave setting did not close a click-opened menu (enabled=${c.options.closeOnLeave}, ` +
        `action=${c.hoverAction}, inside=${c.shell.isInIsland([m.x + 30, m.y + 120])}, ` +
        `pressed=${c.pointerPressed}, click=${c.options.openOnClick}, hover=${c.options.openOnHover})`);

    await click(right - 14, m.y + 9);
    await until(() => menu.isOpen, 'Could not reopen Quick Settings for submenu pointer test');
    assert(wifi.menu.open({animate: false}), 'Could not open Wi-Fi menu for pointer-region test');
    await until(() => wifi.menu.actor.mapped && wifi.menu.actor.height > 1,
        'Wi-Fi menu did not expand for pointer-region test');
    const [wifiX, wifiY] = wifi.menu.actor.get_transformed_position();
    const [wifiW, wifiH] = wifi.menu.actor.get_transformed_size();
    await move(wifiX + wifiW / 2, wifiY + wifiH / 2);
    await sleep(100);
    assert(menu.isOpen && wifi.menu.isOpen,
        `Moving into a submenu was treated as leaving the Quick Settings region ` +
        `(active=${menu._activeMenu === wifi.menu}, inside=${c.shell.isInIsland([wifiX + wifiW / 2, wifiY + wifiH / 2])}, ` +
        `rect=${wifiX},${wifiY},${wifiW},${wifiH})`);
    await move(m.x + 30, m.y + 120);
    await until(() => c.state.value === 'collapsed',
        'Pointer leaving the submenu did not close Quick Settings when enabled');
    settings.set_string('panel-opening-method', 'click');
    settings.set_boolean('close-on-pointer-leave', false);

    const frames = {opening: 0, closing: 0};
    const badFrames = [];
    const animationProbe = c.timeline.connect('new-frame', () => {
        if (Object.hasOwn(frames, c.state.value)) {
            frames[c.state.value]++;
            if (!anchored())
                badFrames.push(c.state.value);
        }
    });
    menu.open({animate: false});
    await until(() => frames.opening > 0, 'Opening did not animate');
    menu.close({animate: false});
    await until(() => frames.closing > 0, 'Closing did not animate');
    menu.open({animate: false});
    await until(() => c.state.value === 'expanded', 'Interrupted animation did not reopen');
    c.timeline.disconnect(animationProbe);
    assert(!badFrames.length, 'An animated frame drifted from the lower edge');
    await click(right - 14, m.y + 9);
    await until(() => c.state.value === 'collapsed', 'Expanded trigger did not close');

    menu.open({animate: false});
    await sleep(50);
    const rollbackProbe = new QuickToggle({
        title: 'Rollback probe',
        accessible_name: 'Rollback Probe',
        toggleMode: true,
    });
    menu.addItem(rollbackProbe);
    settings.set_strv('hidden-components', ['network', 'extension:rollback-probe']);
    await until(() => wifi.get_parent() !== grid && rollbackProbe.get_parent() !== grid,
        'Selected native and extension buttons were not hidden before rollback test');
    rollbackProbe.hide();
    assert(!rollbackProbe.visible, 'Test component failed to enter its native hidden state');
    sliderProbe.emit('drag-begin');
    assert(c.shell.isSliderDragging(), 'Slider did not enter the drag state');
    sliderProbe.destroy();
    assert(!c.shell.isSliderDragging(), 'Destroyed slider kept blocking pointer-leave closure');
    await disable();
    const restoredButtons = new Set();
    const collectRestoredButtons = actor => {
        if (actor instanceof St.Button)
            restoredButtons.add(actor);
        for (const child of actor.get_children?.() ?? [])
            collectRestoredButtons(child);
    };
    collectRestoredButtons(grid);
    collectRestoredButtons(row);
    assert([...restoredButtons].every(button => !button.has_style_class_name('kara-inactive')),
    'Kara left its temporary button styling on native controls after disable');
    assert(rollbackProbe.get_parent() === grid && !rollbackProbe.visible,
        `Disable restored a component hidden by another owner ` +
        `(parent=${rollbackProbe.get_parent() === grid}, visible=${rollbackProbe.visible}, ` +
        `mapped=${rollbackProbe.mapped})`);
    grid.remove_child(rollbackProbe);
    rollbackProbe.destroy();
    for (const [index, [name, actual]] of [
        ['menu.open', menu.open], ['menu.close', menu.close],
        ['positioning', menu._boxPointer.setPosition], ['inline style', menu.actor.style],
        ['indicator opacity', source._indicators.opacity], ['indicator parent', source.container.get_parent()],
        ['dimming method', menu._setDimmed],
    ].entries())
        assert(actual === initial[index], `Disable did not restore ${name}`);
    assert(!menu.isOpen && !global.stage.get_grab_actor(), 'Disable left an open menu or modal grab');
    assert(sizeFlags().every((flag, index) => flag === nativeSizeFlags[index]),
        'Disable restored the native menu size as a fixed allocation');
    assert(nativeOrder.every((item, index) => grid.get_child_at_index(index) === item) &&
        nativeOrder.filter(item => item !== wifi)
            .every((item, i) => item.visible === nativeGridVisibility[nativeOrder.indexOf(item)]),
    `Disable did not restore native contents while preserving an external visibility change ` +
        `(order=${nativeOrder.map((item, index) => grid.get_child_at_index(index) === item).join(',')}, ` +
        `wifiParent=${wifi.get_parent() === grid}, wifiVisible=${wifi.visible}, ` +
        `visibility=${nativeOrder.map(item => item.visible).join(',')})`);
    assert(!keyboardIndicator.menu.actor.has_style_class_name('kara-indicator-menu') &&
        !probeIndicator.menu.actor.has_style_class_name('kara-indicator-menu'),
    'Indicator styles survived disable');
    assert(row.get_children().every((item, index) => item === nativeSystemButtons[index]),
        'Native system action order was not restored');
    probeIndicator.destroy();
    wifi.show();
    settings.set_strv('hidden-components', []);
    assert(powerToggle._title.text === (powerToggle.title ?? ''),
        'Disable did not restore the native battery caption');
    assert(screenshotButton.visible === screenshotVisible &&
        [wifi, bluetooth, powerProfiles].every(item => !item.has_style_class_name('kara-split')) &&
        [wifi, bluetooth, powerProfiles, shutdown].every(item =>
            !item.menu.box.has_style_class_name('kara-submenu')),
    'Disable did not restore native system actions or submenu styles');
    assert(menu.open({animate: false}), 'Original Quick Settings failed after restore');
    await sleep(200);
    await capture('stock');
    menu.close({animate: false});
    await exerciseOverviewRollback(enable, disable, settings);
    const second = await enable();
    const secondSettings = entry.stateObj.getSettings();
    assert(!secondSettings.get_strv('hidden-components').includes('system-battery'),
        'Saved battery visibility was lost');
    secondSettings.set_string('overview-behavior', 'stock');
    Main.overview.show();
    await until(() => Main.overview.visible && second.state.value === 'disabled',
        'Stock Quick Settings was not restored in Overview');
    assert(menu.open === initial[0], 'Original popup implementation was not restored in Overview');
    assert(!menu.actor.get_effects().includes(second.contourMask), 'Stock menu retained the contour mask');
    Main.overview.hide();
    await until(() => second.state.value === 'collapsed', 'Kara did not return after Overview');

    menu.open({animate: false});
    await until(() => second.state.value === 'expanded', 'Could not open menu before rollback on error');
    menu.close({animate: false});
    assert(menu._boxPointer.visible, 'Test did not reach the closing fade');
    second._measure = () => { throw new Error('Injected refresh error for testing rollback'); };
    second._queueRefresh();
    await until(() => menu.open === initial[0], 'Runtime failure did not restore native methods');
    assert(!menu._boxPointer.visible && !global.stage.get_grab_actor(),
        'Rollback during the closing fade left the menu visible or input grabbed');
    assert(sizeFlags().every((flag, index) => flag === nativeSizeFlags[index]),
        'Runtime rollback left fixed native size constraints');
    await disable();

    if (GLib.getenv('KARA_TEST_PREFS')) {
        Main.extensionManager.openExtensionPrefs(UUID, '', {});
        await until(() => global.get_window_actors().some(actor =>
            actor.meta_window.title?.includes('Kara')), 'About window was not mapped');
        await sleep(850);
        await capture('about');
    }

    print('KARA SHELL SMOKE PASSED');
}

async function exerciseApplicationGrid(settings) {
    settings.set_boolean('dock-app-drawer', false);
    const controls = Main.overview._overview.controls;
    const gridState = controls._stateAdjustment;
    const allApps = Main.overview.dash._showAppsIcon;
    const overviewSettled = () => Main.overview.visible && !Main.overview.animationInProgress;
    Main.overview.showApps();
    await until(() => overviewSettled() && gridState.value === ControlsState.APP_GRID,
        'The application grid was unavailable by default');
    settings.set_boolean('disable-application-grid', true);
    await until(() => gridState.value === ControlsState.WINDOW_PICKER &&
        !controls.appDisplay.visible && !allApps.visible && Main.overview.searchEntry.mapped,
    'Disabling the application grid did not return to the window picker');
    controls._toggleAppsPage();
    controls.gestureProgress(ControlsState.APP_GRID);
    assert(gridState.value === ControlsState.WINDOW_PICKER && !Main.overview.dash.showAppsButton.checked,
        'A shortcut or a swipe made the disabled grid available');
    Main.overview.hide();
    await until(() => !Main.overview.visible, 'The window picker did not close');
    Main.overview.showApps();
    await until(() => overviewSettled() && gridState.value === ControlsState.WINDOW_PICKER,
        'Show Apps did not open the window picker with the grid disabled');
    settings.reset('disable-application-grid');
    await until(() => allApps.visible && gridState.upper === ControlsState.APP_GRID,
        'Reenabling the application grid did not restore its launcher and state range');

    settings.set_boolean('dock-show-applications', false);
    await until(() => !allApps.visible, 'The Kara dock did not hide its launcher');
    settings.set_boolean('disable-application-grid', true);
    settings.set_boolean('desktop-dock-enabled', false);
    await until(() => !Main.overview.dash.has_style_class_name('kara-dock'),
        'The dock setting did not restore native Dash');
    assert(!allApps.visible, 'The native dock exposed its launcher while the grid was disabled');
    settings.reset('disable-application-grid');
    await until(() => allApps.visible, () => `Native launcher remained hidden after restoring the grid: ` +
        `upper=${gridState.upper}, dash=${Main.overview.dash.style_class}, ` +
        `sameLauncher=${allApps === Main.overview.dash._showAppsIcon}`);
    settings.reset('dock-show-applications');
    settings.reset('desktop-dock-enabled');

    Main.overview.hide();
    await until(() => !Main.overview.visible, 'Overview did not close after checking the grid setting');
    settings.reset('dock-app-drawer');
}

async function exerciseDockDrawer(pointer, move, click, settings) {
    const overview = Main.overview;
    const controls = overview._overview.controls;
    let start;
    let stops;
    const tracker = {confirmSwipe(_distance, points, progress) {
        start = progress;
        stops = points;
    }};
    const swipe = (progress, target) => {
        overview._gestureBegin(tracker);
        overview._gestureUpdate(tracker, progress);
        overview._gestureEnd(tracker, 0, Math.max(stops[0], Math.min(target, stops.at(-1))));
    };
    const panel = () => overview.dash.get_parent()?.get_parent()?.get_children().find(actor =>
        actor.name === 'kara-dock-app-panel');
    const drawer = () => panel()?.get_first_child();
    swipe(0.65, ControlsState.WINDOW_PICKER);
    await until(() => overview.visible && !overview.animationInProgress,
        'The first swipe did not open Overview');
    assert(!panel()?.visible && !controls.appDisplay.visible,
        'The first swipe also opened applications');
    const root = overview.dash.get_parent();
    let maxLift = 0;
    let hasIntermediateFrame = false;
    const animated = root.connect('notify::translation-y', () => {
        const lift = -root.translation_y;
        maxLift = Math.max(maxLift, lift);
        hasIntermediateFrame ||= lift > 1 && lift < drawer().height - 1;
    });
    const drawerSettled = () => drawer()?.mapped && drawer().opacity === 255 &&
        root.translation_y === -drawer().height;
    try {
        swipe(1.7, ControlsState.APP_GRID);
        await until(() => {
            const view = drawer();
            const offset = view.get_child_transform()?.get_value(3, 1);
            return view.opacity > 0 && view.opacity < 255 && offset > 0;
        }, 'The app icons did not fade and glide inside the scrolling viewport');
        await until(() => drawerSettled() && drawer().vadjustment.upper > drawer().vadjustment.page_size,
            'The second swipe did not open a scrollable dock');
    } finally {
        root.disconnect(animated);
    }
    const viewport = drawer();
    assert(hasIntermediateFrame && maxLift > viewport.height + 1,
        'The dock drawer did not ease past its target before settling');
    assert(!controls.appDisplay.visible && controls._stateAdjustment.value === ControlsState.WINDOW_PICKER,
        'The second swipe also opened GNOME’s app grid');
    const [x, y] = viewport.get_transformed_position();
    const [, dockY] = overview.dash.get_transformed_position();
    const [, panelY] = panel().get_transformed_position();
    const monitor = Main.layoutManager.primaryMonitor;
    const [clipX, clipY, clipWidth] = panel().get_clip();
    assert(Math.abs(dockY - panelY - clipY) <= 2 && Math.abs(y - dockY - overview.dash.height) <= 2 &&
        Math.abs(y + viewport.height - monitor.y - monitor.height) <= 2,
    'The favorites row and grid did not form one dock attached to the bottom edge');
    assert(!viewport.vscrollbar_visible, 'The app drawer showed a scroll bar');
    const grid = viewport.get_child();
    let tiles = grid.get_first_child().get_children();
    assert(tiles.length === 6 && tiles.reduce((width, tile) => width + tile.width, 0) <= viewport.width,
        'The app drawer clipped its last column');
    assert(tiles.every(tile => tile.child instanceof St.Icon && tile.child.icon_size === 56 && tile.accessible_name),
        'The app drawer tiles did not have large icons with accessible names');
    const [background] = await new Shell.Screenshot().pick_color(Math.floor(x + viewport.width / 2),
        Math.floor(y + 6));
    assert(background.red === 0 && background.green === 0 && background.blue === 0,
        'The app drawer background was not black');
    const expanded = panel();
    const [panelX] = expanded.get_transformed_position();
    const leftEdge = panelX + clipX;
    const shoulder = settings.get_int('outer-radius') * St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const probe = new St.Widget({style: 'background-color: #ff00ff;'});
    probe.set_position(expanded.x, expanded.y + expanded.height - shoulder);
    probe.set_size(expanded.width, shoulder);
    expanded.get_parent().insert_child_below(probe, expanded);
    try {
        const screenshot = new Shell.Screenshot();
        for (const sampleX of [leftEdge + 0.6 * shoulder, leftEdge + clipWidth - 0.6 * shoulder]) {
            const bottom = monitor.y + monitor.height;
            const [tip] = await screenshot.pick_color(Math.round(sampleX), bottom - 2);
            const [above] = await screenshot.pick_color(Math.round(sampleX), bottom - Math.floor(shoulder * 0.8));
            assert(tip.red === 0 && tip.green === 0 && tip.blue === 0 &&
                above.red === 255 && above.green === 0 && above.blue === 255,
            'The dock did not curve into the bottom edge on both sides');
        }
    } finally {
        probe.destroy();
    }
    await capture('dock-app-drawer');
    const adjustment = viewport.vadjustment;
    const [tileX, tileY] = tiles[0].get_transformed_position();
    const hoveredTiles = () => grid.get_children().flatMap(row => row.get_children()).filter(tile =>
        tile.has_style_pseudo_class('kara-pointer-hover'));
    await move(tileX + tiles[0].width / 2, tileY + tiles[0].height / 2);
    await until(() => hoveredTiles().length === 1 && hoveredTiles()[0] === grid.get_first_child()?.get_first_child(),
        'The first app tile did not highlight');
    adjustment.value = grid.get_first_child().get_first_child().height;
    const nextTile = () => grid.get_child_at_index(1)?.get_first_child();
    await until(() => hoveredTiles().length === 1 && hoveredTiles()[0] === nextTile(),
        () => 'Scrolling under a stationary pointer left stale hover: ' +
            hoveredTiles().map(tile => tile.accessible_name).join(', ') +
            ` (expected ${nextTile()?.accessible_name}, scroll=${adjustment.value})`);
    await move(x + viewport.width / 2, y - 10);
    await until(() => !hoveredTiles().length, 'Leaving the app grid left a stale highlight');
    const staleTiles = grid.get_first_child().get_children().slice(0, 2);
    try {
        for (const tile of staleTiles)
            tile.add_style_pseudo_class('hover');
        assert(staleTiles.every(tile => tile.get_theme_node().get_background_color().alpha === 0),
            'Stale native hover flags still painted several app tiles');
    } finally {
        for (const tile of staleTiles)
            tile.remove_style_pseudo_class('hover');
    }
    adjustment.value = 0;
    await move(x + viewport.width / 2, y + viewport.height / 2);
    const wheel = direction => pointer.notify_discrete_scroll(GLib.get_monotonic_time(),
        direction, Clutter.ScrollSource.WHEEL);
    const finger = delta => pointer.notify_scroll_continuous(GLib.get_monotonic_time(), 0, delta,
        Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
    const scrollSamples = [];
    const scrollSignal = adjustment.connect('notify::value', () => scrollSamples.push(adjustment.value));
    try {
        wheel(Clutter.ScrollDirection.DOWN);
        await until(() => scrollSamples.length > 2, 'Mouse wheel skipped the intermediate scroll frames');
        await sleep(700);
        const settledScroll = adjustment.value;
        await sleep(100);
        assert(settledScroll > 0 && adjustment.value === settledScroll,
            `Mouse wheel did not settle: ${settledScroll} → ${adjustment.value}`);
    } finally {
        adjustment.disconnect(scrollSignal);
    }
    adjustment.value = adjustment.upper - adjustment.page_size;
    let bottomStretch = 0;
    const edgeSignal = grid.connect('notify::translation-y', () => {
        bottomStretch = Math.min(bottomStretch, grid.translation_y);
    });
    try {
        wheel(Clutter.ScrollDirection.DOWN);
        await until(() => bottomStretch < -1,
            () => `The grid did not stretch at the bottom: offset=${bottomStretch}, ` +
                `scroll=${adjustment.value}, limit=${adjustment.upper - adjustment.page_size}`);
        assert(adjustment.value === adjustment.upper - adjustment.page_size,
            'The scroll position went past the end of the grid');
        await until(() => grid.translation_y === 0, 'The bottom edge did not spring back');
    } finally {
        grid.disconnect(edgeSignal);
    }
    adjustment.value = 0;
    finger(-3);
    await until(() => grid.translation_y > 1, 'Scrolling up at the start did not stretch the grid');
    await until(() => grid.translation_y === 0, 'The top edge did not spring back');
    finger(3);
    await until(() => adjustment.value > 0, 'Smooth finger scrolling did not move the app drawer');
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    const scrollOffset = 38 * scale;
    adjustment.value = scrollOffset;
    await sleep(100);
    await capture('dock-app-drawer-scroll');
    const tile = grid.get_first_child().get_first_child();
    const oldStyle = tile.style;
    tile.style = 'background-color: #ffffff;';
    try {
        await until(() => tile.has_allocation() && adjustment.value === scrollOffset,
            'The test tile was not positioned at the scroll edge');
        const screenshot = new Shell.Screenshot();
        const sampleX = Math.floor(x + 16 * scale);
        const sample = async distance => {
            const [color] = await screenshot.pick_color(sampleX, Math.floor(y + (8 + distance) * scale));
            return color.red;
        };
        const topInk = await sample(2);
        const middleInk = await sample(12);
        const fullInk = await sample(26);
        assert(topInk < 30 && middleInk > 55 && middleInk < 200 && fullInk > 235,
            `The grid did not fade out at the top edge: ${topInk}, ${middleInk}, ${fullInk}`);
    } finally {
        tile.style = oldStyle;
    }
    const favoriteIds = global.settings.get_strv('favorite-apps');
    const names = () => grid.get_children().flatMap(row => row.get_children().map(tile => tile.accessible_name));
    const appSystem = Shell.AppSystem.get_default();
    const pinnedNames = favoriteIds.map(id => appSystem.lookup_app(id)?.get_name()).filter(Boolean);
    assert(pinnedNames.every(name => !names().includes(name)), 'Pinned apps were duplicated in the app grid');
    const alreadyListed = names();
    const app = appSystem.get_installed().find(info => !favoriteIds.includes(info.get_id()) &&
        alreadyListed.filter(name => name === info.get_display_name()).length === 1);
    assert(app, 'No app available for the pin and unpin test');
    const retained = grid.get_children().flatMap(row => row.get_children())
        .find(item => item.accessible_name !== app.get_display_name());
    const retainedName = retained.accessible_name;
    retained.grab_key_focus();
    try {
        global.settings.set_strv('favorite-apps', [...favoriteIds, app.get_id()]);
        await until(() => !names().includes(app.get_display_name()), 'Pinning did not remove the app from the grid');
    } finally {
        global.settings.set_strv('favorite-apps', favoriteIds);
    }
    await until(() => names().includes(app.get_display_name()), 'Unpinning did not restore the app to the grid');
    assert(global.stage.get_key_focus()?.accessible_name === retainedName,
        'Rebuilding the app drawer lost keyboard focus');
    tiles = grid.get_first_child().get_children();

    swipe(0.4, ControlsState.HIDDEN);
    assert(start === ControlsState.APP_GRID && stops[0] === ControlsState.WINDOW_PICKER && overview.visible,
        'A long downward swipe skipped the animated drawer close');
    assert(!viewport.reactive && tiles.every(tile => !tile.reactive && !tile.can_focus),
        'The app grid kept accepting input during close');
    const openLift = root.translation_y;
    await until(() => root.translation_y > openLift + 4 && expanded.visible &&
        viewport.opacity > 0 && viewport.opacity < 255,
    'Closing the dock did not lower the favorites row and fade the grid');
    const reversingLift = root.translation_y;
    overview.showApps();
    assert(Math.abs(root.translation_y - reversingLift) <= 1,
        'Reopening reset the position of the moving favorites row');
    await until(() => drawerSettled() && root.translation_y === openLift,
        'Reopened dock did not return to its expanded shape');
    swipe(1.3, ControlsState.WINDOW_PICKER);
    await until(() => !expanded.visible && overview.visible && root.translation_y === 0,
        'Downward swipe did not restore the collapsed dock');
    settings.set_boolean('animation-enabled', false);
    try {
        overview.showApps();
        await until(drawerSettled,
            () => `The dock did not expand with animations disabled: mapped=${viewport.mapped}, ` +
                `opacity=${viewport.opacity}, lift=${-root.translation_y}, height=${viewport.height}, ` +
                `allocated=${expanded.has_allocation()}`);
        swipe(1.3, ControlsState.WINDOW_PICKER);
        assert(!expanded.visible && root.translation_y === 0,
            'The dock did not collapse immediately with animations disabled');
    } finally {
        settings.reset('animation-enabled');
    }
    overview.showApps();
    await until(() => viewport.mapped, 'Show Apps did not open the dock drawer');
    const appsButton = overview.dash.showAppsButton;
    const clickApps = async () => {
        let x, y;
        await until(() => {
            const [left, top] = appsButton.get_transformed_position();
            const [width, height] = appsButton.get_transformed_size();
            x = Math.floor(left + width / 2);
            y = Math.floor(top + height / 2);
            const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            return picked && appsButton.contains(picked);
        }, () => `Show Apps was not pickable at ${x},${y} in state ${controls._stateAdjustment.value}`);
        await click(x, y);
    };
    settings.set_boolean('dock-app-drawer', false);
    try {
        await until(() => !expanded.visible && !overview.animationInProgress,
            'Selecting GNOME left the Kara drawer open');
        swipe(1.7, ControlsState.APP_GRID);
        await until(() => controls.appDisplay.mapped && controls._stateAdjustment.value === ControlsState.APP_GRID,
            'Selecting GNOME did not route the second swipe to the app grid');
        assert(!expanded.visible, 'The GNOME gesture also opened the Kara drawer');
        await clickApps();
        await until(() => controls._stateAdjustment.value === ControlsState.WINDOW_PICKER,
            'The Show Apps button did not close the GNOME grid');
        await clickApps();
        await until(() => controls._stateAdjustment.value === ControlsState.APP_GRID,
            'The Show Apps button did not reopen the GNOME grid');
    } finally {
        settings.reset('dock-app-drawer');
    }
    await until(() => controls._stateAdjustment.value === ControlsState.WINDOW_PICKER &&
        !controls.appDisplay.visible, 'Selecting Kara left the GNOME grid open');
    await clickApps();
    await until(() => viewport.mapped && !controls.appDisplay.visible,
        () => `Selecting Kara did not route Show Apps: mapped=${viewport.mapped}, ` +
            `grid=${controls.appDisplay.visible}/${controls.appDisplay.opacity}, ` +
            `state=${controls._stateAdjustment.value}, checked=${appsButton.checked}`);
    await until(drawerSettled, 'The drawer did not settle before leaving Overview');
    settings.set_double('animation-speed', 0.55);
    try {
        overview.hide();
        await until(() => !overview.visible, 'GNOME did not finish leaving Overview');
        assert(expanded.mapped && root.translation_y < 0,
            'Leaving Overview interrupted the dock’s closing spring');
        await until(() => !expanded.visible && root.translation_y === 0,
            'The desktop dock did not finish the same closing animation');
    } finally {
        settings.reset('animation-speed');
    }
}

async function exerciseFullscreenCorners(second, secondSettings, click) {
    const m = Main.layoutManager.primaryMonitor;
    const right = m.x + m.width;
    const source = Main.panel.statusArea.quickSettings;
    const menu = source.menu;
    const oldWindows = new Set(global.get_window_actors());
    await createTestWindow({width: 240, height: 140});
    await waitTestWindows();
    const findWindow = () => global.get_window_actors().find(actor => !oldWindows.has(actor));
    await until(findWindow, 'Test window was not created');
    const window = findWindow().meta_window;
    window.move_to_monitor(m.index);
    window.make_fullscreen();
    await until(() => second.shell.fullscreen && second.state.value === 'disabled',
        'Default fullscreen behavior did not hide Kara');
    const fullscreenCorners = () => [...second.displayCorners.actors.keys()]
        .filter(key => key.startsWith(`${m.index}:`));
    await until(() => fullscreenCorners().length === 4 &&
        second.displayCorners.actors.get(`${m.index}:false:false`)?.y === m.y,
    'Fullscreen did not round all corners at the screen edges');
    Main.overview.show();
    const maskedClone = actor => {
        if (actor.get_effect('kara-fullscreen-window-corners'))
            return actor;
        for (const child of actor.get_children()) {
            const clone = maskedClone(child);
            if (clone)
                return clone;
        }
        return null;
    };
    const group = Main.layoutManager.overviewGroup;
    await until(() => maskedClone(group), 'Overview did not round the fullscreen window preview');
    secondSettings.set_boolean('display-fullscreen-corners', false);
    await until(() => !maskedClone(group), 'Turning off fullscreen rounding left an Overview mask');
    Main.overview.hide();
    await until(() => !Main.overview.visible && !fullscreenCorners().length,
        'Turning off fullscreen rounding left screen corners behind');
    const appId = window.get_wm_class() || Shell.WindowTracker.get_default().get_window_app(window)?.get_id();
    assert(appId, 'Test window had no application ID or WM class');
    secondSettings.set_strv('fullscreen-corner-exceptions', [appId]);
    secondSettings.reset('display-fullscreen-corners');
    await sleep(100);
    assert(!fullscreenCorners().length, 'An excluded app still got fullscreen corners');
    secondSettings.set_string('fullscreen-behavior', 'show');
    await until(() => second.state.value === 'collapsed' && second.fallbackButton.mapped,
        'Fullscreen trigger did not become pickable');
    assert(![...second.displayCorners.actors.keys()].some(key => key.startsWith(`${m.index}:`)),
        'Enabling fullscreen Quick Settings also showed display corners');
    await click(right - 14, m.y + 9);
    await until(() => second.state.value === 'expanded', 'Fullscreen trigger did not open');
    menu.close({animate: false});
    secondSettings.reset('fullscreen-corner-exceptions');
    window.unmake_fullscreen();
    await until(() => !second.shell.fullscreen && source.mapped, 'Fullscreen exit did not restore the panel');
    await until(() => second.displayCorners.actors.get(`${m.index}:false:false`)?.visible,
        'Fullscreen exit did not restore display corners');
    secondSettings.reset('fullscreen-behavior');

    window.maximize();
    await until(() => window.is_maximized() && !window.is_fullscreen(),
        'Test window did not maximize separately from fullscreen');
    Main.overview.show();
    await until(() => maskedClone(group) && !Main.overview.animationInProgress,
        'Overview did not round the maximized window preview');
    const clone = maskedClone(group);
    const [x, y] = clone.get_transformed_position();
    const [width, height] = clone.get_transformed_size();
    const frame = window.get_frame_rect();
    const buffer = window.get_buffer_rect();
    const cornerX = Math.ceil(x + (frame.x - buffer.x) * width / buffer.width) + 2;
    const cornerY = Math.floor(y + (frame.y + frame.height - buffer.y) * height / buffer.height) - 3;
    const screenshot = new Shell.Screenshot();
    const readCorner = async () => (await screenshot.pick_color(cornerX, cornerY))[0].to_string();
    const rounded = await readCorner();
    await capture('maximized-rounded');
    secondSettings.set_boolean('display-fullscreen-corners', false);
    await until(() => !maskedClone(group), 'Disabling rounding left a maximized window mask');
    const square = await readCorner();
    await capture('maximized-square');
    assert(rounded !== square, `Maximized preview corner kept the same pixel: ${rounded}`);
    secondSettings.reset('display-fullscreen-corners');
    Main.overview.hide();
    await until(() => !Main.overview.visible, 'Overview did not close after checking maximized rounding');
    window.delete(global.get_current_time());
    await until(() => !findWindow(), 'Fullscreen test window did not close');
}

async function exerciseDock({settings, pointer, move, click, key, enable, disable}) {
    const monitor = Main.layoutManager.primaryMonitor;
    const center = monitor.x + Math.floor(monitor.width / 2);
    const bottom = monitor.y + monitor.height - 1;
    const stockDash = Main.overview.dash;
    const hosts = () => Main.uiGroup.get_children().filter(actor => actor.name === 'kara-dock-host');
    const docks = () => hosts().flatMap(host =>
        host.get_children().filter(actor => actor.name === 'kara-desktop-dock'));
    const onPrimary = () => docks().find(actor => {
        const host = actor.get_parent();
        return host.x <= center && host.x + host.width > center && host.y + host.height === bottom + 1;
    });
    const shellSettings = new Gio.Settings({schema_id: 'org.gnome.shell'});
    const favorites = Shell.AppSystem.get_default().get_installed().filter(app =>
        app.should_show() && app.get_id().endsWith('.desktop')).slice(0, 2).map(app => app.get_id());
    assert(favorites.length === 2, 'The fixture needs two installed desktop applications');
    shellSettings.set_strv('favorite-apps', favorites);
    const favoriteIcon = dash => dash?._box.get_children().find(item =>
        !item.animatingOut && item.child?.app?.get_id() === favorites[0]);
    await until(() => onPrimary()?.mapped && favoriteIcon(onPrimary().get_first_child()),
        'Empty desktop did not show the native Kara dash and its favorites');
    const desktopDash = onPrimary().get_first_child();
    await until(() => desktopDash.opacity === 255 && !desktopDash.has_clip,
        'Desktop dock did not finish appearing before Overview');
    const dockHost = onPrimary().get_parent();
    const startingWidth = dockHost.width;
    settings.set_boolean('dock-show-applications', false);
    await until(() => !desktopDash._showAppsIcon.visible && dockHost.width < startingWidth,
        'Hiding All Apps did not remove the button and its space');
    settings.set_boolean('dock-show-applications', true);
    await until(() => desktopDash._showAppsIcon.visible && dockHost.width === startingWidth,
        'All Apps setting did not restore the button');
    settings.set_int('dock-icon-size', 24);
    await until(() => desktopDash.iconSize === 24 && dockHost.width < startingWidth,
        'Dock size setting did not resize the icons and panel');
    settings.set_int('dock-icon-size', 48);
    await until(() => desktopDash.iconSize === 48 && dockHost.width === startingWidth,
        'Restoring the dock size did not restore its width');

    const third = Shell.AppSystem.get_default().get_installed().find(app =>
        app.should_show() && app.get_id().endsWith('.desktop') && !favorites.includes(app.get_id()));
    if (third && St.Settings.get().enable_animations &&
        St.Settings.get().reduced_motion !== St.ReducedMotion.REDUCE) {
        const thirdItem = () => desktopDash._box.get_children().find(item =>
            item.child?.app?.get_id() === third.get_id());
        const iconFits = () => {
            const icon = thirdItem().child.icon;
            const [outerX] = desktopDash._box.get_transformed_position();
            const [outerWidth] = desktopDash._box.get_transformed_size();
            const [iconX] = icon.get_transformed_position();
            const [iconWidth] = icon.get_transformed_size();
            return iconX >= outerX - 2 && iconX + iconWidth <= outerX + outerWidth + 2;
        };
        shellSettings.set_strv('favorite-apps', [...favorites, third.get_id()]);
        await until(() => thirdItem()?.child.opacity > 0 && thirdItem().child.opacity < 255 &&
            thirdItem().child.translation_y > 0 && dockHost.width > startingWidth &&
            thirdItem().scale_x > 0 && thirdItem().scale_x < 1,
        'An added icon did not slide in while the dock grew');
        assert(iconFits(), 'The dock clipped the entering icon at its edge');
        await until(() => thirdItem()?.child.opacity === 255 &&
            thirdItem().scale_x === 1 && !thirdItem().get_transition('scale-x'),
        'The opening icon did not settle');
        const largerWidth = dockHost.width;
        shellSettings.set_strv('favorite-apps', favorites);
        await until(() => thirdItem()?.child.opacity < 255 && thirdItem().child.translation_y > 0 &&
            dockHost.width < largerWidth && dockHost.width > startingWidth &&
            thirdItem().scale_x > 0 && thirdItem().scale_x < 1,
        'A removed icon did not slide down while the dock shrank');
        assert(iconFits(), 'The dock clipped the exiting icon at its edge');
        await until(() => !thirdItem() && dockHost.width === startingWidth,
            'The removed icon or its layout space was left behind');
    }
    const appIcon = favoriteIcon(desktopDash);
    const originalLabel = appIcon.child.accessible_name;
    const hoverApp = async () => {
        const [x, y] = appIcon.child.get_transformed_position();
        await move(x + appIcon.child.width / 2, y + appIcon.child.height / 2);
    };
    await hoverApp();
    await sleep(350);
    assert(!appIcon.label.visible && !desktopDash._showLabelTimeoutId,
        'Application tooltip opened with labels disabled');
    settings.set_boolean('dock-show-app-labels', true);
    await move(center, monitor.y + 100);
    await hoverApp();
    await until(() => appIcon.label.mapped, 'Enabling app labels did not restore hover tooltips');
    settings.reset('dock-show-app-labels');
    assert(!appIcon.label.visible && appIcon.child.accessible_name === originalLabel,
        'Disabling app labels did not hide the tooltip or changed accessibility');
    const longLabel = 'Очень длинное локализованное название приложения '.repeat(8);
    appIcon.setLabelText(longLabel);
    appIcon.showLabel();
    await until(() => appIcon.label.mapped && appIcon.label.has_allocation(),
        'The long application label was not allocated');
    const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
    assert(appIcon.label.width <= 320 * scale + 24 * scale &&
        appIcon.child.accessible_name === longLabel,
    `Long label width: ${appIcon.label.width}, accessible name kept: ${appIcon.child.accessible_name === longLabel}`);
    appIcon.setLabelText(originalLabel);
    appIcon.hideLabel();
    const originalIcons = desktopDash.iconSize;
    const desktopSize = desktopDash.get_transformed_size();
    assert(desktopDash === stockDash, 'The desktop created a second primary Dash');
    const desktopContour = onPrimary().get_parent().get_children().find(actor =>
        actor.name === 'kara-dock-surface' && actor.visible && actor.get_next_sibling() === onPrimary());
    assert(desktopContour, 'Desktop dock did not have a painted contour');
    Main.overview.show();
    await until(() => stockDash.mapped && !onPrimary() &&
        !Main.overview.animationInProgress,
    'The shared Dash did not enter Overview');
    assert(favoriteIcon(stockDash) === appIcon && stockDash.iconSize === originalIcons,
        'Entering Overview replaced or resized the application icons');
    const overviewSize = stockDash.get_transformed_size();
    assert(overviewSize.every((value, i) => Math.abs(value - desktopSize[i]) <= 2),
        `Dock resized on Overview entry: ${desktopSize} → ${overviewSize}`);
    const controls = Main.overview._overview.controls;
    const slot = desktopContour.get_parent().get_parent();
    const layers = controls.get_children();
    assert(layers.indexOf(slot) > layers.indexOf(controls._workspacesDisplay),
        'The workspace preview can paint over the dock');
    assert(slot.height >= stockDash.height - 1, 'Overview did not reserve the dock height');
    assert(desktopContour.mapped && desktopContour.visible,
        'Entering Overview discarded the screen-attached dock contour');
    const [, contourY] = desktopContour.get_transformed_position();
    const [, contourHeight] = desktopContour.get_transformed_size();
    assert(Math.abs(contourY + contourHeight - bottom - 1) <= 1,
        `Overview dock floated away from the screen edge at ${contourY + contourHeight}`);
    Main.overview.hide();
    await sleep(30);
    Main.overview.show();
    await sleep(30);
    Main.overview.hide();
    await until(() => !Main.overview.visible && onPrimary().mapped, 'Desktop dock did not return after Overview');
    const dock = onPrimary();
    const dash = dock.get_first_child();
    await until(() => dash.opacity === 255 && !dash.has_clip, 'Dock did not finish its reveal');
    assert(dash === stockDash && favoriteIcon(dash) === appIcon,
        `Leaving Overview replaced primary Dash or icon (same actor: ${dash === stockDash})`);
    assert(docks().length === Main.layoutManager.monitors.length,
        `Expected ${Main.layoutManager.monitors.length} dock hosts, found ${docks().length}`);

    if (GLib.getenv('KARA_TEST_DOCK_SCALE')) {
        const context = St.ThemeContext.get_for_stage(global.stage);
        const scaleFactor = context.scale_factor;
        try {
            context.scale_factor = 2;
            await until(() => context.scale_factor === 2 && dash.get_theme_node().get_padding(St.Side.TOP) === 20,
                'Dock did not use the scaled Shell theme');
            Main.overview.show();
            await until(() => desktopContour.mapped && !Main.overview.animationInProgress,
                'Dock did not settle in scaled Overview');
            const bottomAtScale = actor => actor.get_transformed_position()[1] + actor.get_transformed_size()[1];
            assert(Math.abs(bottomAtScale(desktopContour) - bottom - 1) <= 1,
                'Scaled dock contour detached from the lower edge');
            Main.overview.hide();
            await until(() => !Main.overview.visible && dock.mapped,
                'Scaled dock did not return to desktop');
        } finally {
            context.scale_factor = scaleFactor;
        }
    }

    const windows = new Set(global.get_window_actors());
    await createTestWindow({width: 240, height: 140});
    await waitTestWindows();
    const findWindow = () => global.get_window_actors().find(actor => !windows.has(actor));
    await until(findWindow, 'Dock fixture window did not appear');
    const window = findWindow().meta_window;
    window.move_to_monitor(monitor.index);
    window.activate(global.get_current_time());
    window.move_resize_frame(true, center - 120, monitor.y + 90, 240, 140);
    await until(() => global.display.focus_window === window && dock.mapped,
        'Non-overlapping window hid the dock');

    await move(center, monitor.y + 100);
    settings.set_boolean('dock-smart-hide', false);
    await until(() => !dock.mapped, 'Disabling smart hide left the dock automatically shown');
    window.move_resize_frame(true, center - 120, monitor.y + 150, 240, 140);
    await sleep(100);
    assert(!dock.mapped, 'Moving a window revealed the dock with smart hide disabled');
    await move(center, bottom);
    await until(() => dock.mapped && dash.opacity === 255, 'Bottom edge did not reveal the dock');
    await move(center, monitor.y + 100);
    await until(() => !dock.mapped, 'The dock stayed open after leaving the bottom edge');
    settings.reset('dock-smart-hide');
    await until(() => dock.mapped, 'Enabling smart hide did not restore automatic reveal');

    Main.overview.show();
    await until(() => Main.overview.visible && !Main.overview.animationInProgress && stockDash.mapped,
        'Overview with a window did not settle');
    const button = favoriteIcon(stockDash).child;
    const [buttonX, buttonY] = button.get_transformed_position();
    const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE,
        buttonX + button.width / 2, buttonY + 4);
    assert(picked && button.contains(picked), 'The workspace preview covered the top of a dock icon');
    Main.overview.hide();
    await until(() => !Main.overview.visible && dock.mapped,
        'Dock did not return after Overview with a window');

    window.move_resize_frame(true, center - 120, bottom - 139, 240, 140);
    await move(center, monitor.y + 100);
    await until(() => !dock.mapped, 'Dock stayed above the overlapping window');
    await move(center, bottom);
    await until(() => dock.mapped && dash.opacity === 255 && !dash.has_clip,
        'Bottom edge did not reveal the dock over the overlapping window');
    const bar = dock.get_parent().get_children().find(actor => actor.name === 'kara-dock-surface' &&
        actor.visible && actor.get_next_sibling() === dock);
    const [barX, barY] = bar.get_transformed_position();
    const [pixel] = await new Shell.Screenshot().pick_color(Math.floor(barX + bar.width / 2),
        Math.floor(barY + 2));
    assert(pixel.red === 0 && pixel.green === 0 && pixel.blue === 0,
        'Dock did not paint its black contour');
    await move(center, monitor.y + 100);
    if (St.Settings.get().enable_animations && St.Settings.get().reduced_motion !== St.ReducedMotion.REDUCE) {
        await until(() => dock.mapped && dash.has_clip && dash.opacity < 250,
            'Dock did not enter the closing transition');
        await move(center, bottom);
        await until(() => dock.mapped && dash.opacity === 255 && !dash.has_clip,
            'Returning to the edge did not reverse the dock animation');
        await move(center, monitor.y + 100);
    }
    await until(() => !dock.mapped, 'Dock did not hide after the pointer left');

    const workspaceManager = global.workspace_manager;
    const firstWorkspace = workspaceManager.get_active_workspace();
    const otherWorkspace = workspaceManager.get_workspace_by_index(firstWorkspace.index() + 1) ??
        workspaceManager.append_new_workspace(false, global.get_current_time());
    otherWorkspace.activate(global.get_current_time());
    await until(() => workspaceManager.get_active_workspace() === otherWorkspace && dock.mapped,
        'The dock did not show on an empty workspace');
    firstWorkspace.activate(global.get_current_time());
    window.activate(global.get_current_time());
    await until(() => workspaceManager.get_active_workspace() === firstWorkspace && !dock.mapped,
        'The dock overlapped the focused window after switching workspaces');

    window.make_fullscreen();
    await until(() => global.display.get_monitor_in_fullscreen(monitor.index),
        'Dock fixture did not enter fullscreen');
    await move(center, bottom);
    await sleep(500);
    assert(!dock.mapped && !bar.visible, 'Fullscreen accepted the dock edge reveal');
    assert(docks().filter(item => item !== dock).every(item => item.mapped),
        'Fullscreen unnecessarily hid the dock on a different monitor');
    window.unmake_fullscreen();
    await until(() => dock.mapped && dash.opacity === 255 && !dash.has_clip,
        'Dock did not return after fullscreen');
    const app = dash._box.get_first_child().child;
    app.grab_key_focus();
    await key(Clutter.KEY_Tab);
    assert(dash.contains(global.stage.get_key_focus()), 'Keyboard navigation left the native dock');
    global.stage.set_key_focus(null);

    const [x, y] = app.get_transformed_position();
    const appX = x + app.width / 2;
    const appY = y + app.height / 2;
    await click(appX, appY, Clutter.BUTTON_SECONDARY);
    await until(() => app._menu?.isOpen, 'Native application menu did not open');
    await key(Clutter.KEY_Escape);
    await until(() => !app._menu?.isOpen && !global.stage.get_grab_actor(),
        'Escape did not release the native application menu');
    await move(appX, appY);
    pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.PRESSED);
    await sleep(40);
    await move(appX + 12, appY);
    await sleep(30);
    await move(appX + 28, appY - 18);
    await until(() => app._dragging, () => `Native icon drag did not start (hover=${app.hover}, ` +
        `drag=${!!app._draggable}, menu=${app._menu?.isOpen}, grab=${global.stage.get_grab_actor()})`);
    await disable();
    pointer.notify_button(GLib.get_monotonic_time(), 1, Clutter.ButtonState.RELEASED);
    await until(() => !docks().length && !global.stage.get_grab_actor(),
        'Disabling during drag left the dock or an input grab');
    assert(Main.overview.dash === stockDash && !stockDash.has_style_class_name('kara-dock'),
        'Disabling did not restore the Overview dash');

    await enable();
    settings.set_boolean('desktop-dock-enabled', false);
    await until(() => !docks().length, 'Disabling only the dock left desktop actors');
    await move(center, bottom);
    settings.set_boolean('desktop-dock-enabled', true);
    await until(() => onPrimary()?.mapped, 'Dock setting did not restore the desktop dash');
    settings.set_boolean('animation-enabled', false);
    await until(() => onPrimary()?.get_first_child().opacity === 255 &&
        !onPrimary().get_first_child().has_clip, 'Dock did not snap when animations were disabled');
    await move(center, monitor.y + 100);
    await until(() => !onPrimary()?.mapped, 'Dock did not hide with animations disabled');
    settings.set_boolean('animation-enabled', true);
    await move(center, bottom);
    await until(() => onPrimary()?.mapped, 'Dock did not reveal after restoring animation');
    if (GLib.getenv('KARA_DASH_TO_DOCK_PATH')) {
        const manager = Main.extensionManager;
        const uuid = 'dash-to-dock@micxgx.gmail.com';
        assert(manager.enableExtension(uuid), 'Could not enable Dash to Dock');
        await until(() => manager.lookup(uuid)?.state === 1 && !docks().length,
            'Kara dock did not yield to Dash to Dock');
        assert(manager.disableExtension(uuid), 'Could not disable Dash to Dock');
        await until(() => onPrimary()?.mapped, 'Kara dock did not return after Dash to Dock');
    }
    await move(center, monitor.y + 100);
    if (St.Settings.get().enable_animations && St.Settings.get().reduced_motion !== St.ReducedMotion.REDUCE) {
        await until(() => onPrimary()?.mapped && onPrimary().get_first_child().has_clip,
            'Dock did not begin closing before disable');
    }
    await disable();
    assert(!docks().length, 'Disabling during a dock transition left desktop actors');

    await move(center, bottom);
    await enable();
    await until(() => onPrimary()?.mapped, 'Dock did not begin opening before disable');
    await disable();
    assert(!docks().length && !global.stage.get_grab_actor(),
        'Disabling during dock opening left desktop actors or input grabs');

    await enable();
    Main.overview.show();
    await until(() => Main.overview.visible && stockDash.mapped && !onPrimary(),
        'Dock did not transfer to Overview before disable');
    await disable();
    assert(stockDash.get_parent() === controls && controls.layout_manager._dash === stockDash &&
        !stockDash.has_style_class_name('kara-dock') && !stockDash.has_clip,
    'Disabling in Overview did not return its native actor, layout or input');
    Main.overview.hide();
    await until(() => !Main.overview.visible, 'Overview did not close after disabling Kara');
}

async function exerciseOverviewRollback(enable, disable, settings) {
    const prototype = WorkspaceBackground.prototype;
    const original = prototype._updateBorderRadius;
    const findActor = (actor, matches) => {
        if (matches(actor))
            return actor;
        for (const child of actor.get_children()) {
            const match = findActor(child, matches);
            if (match)
                return match;
        }
        return null;
    };
    try {
        await enable();
        settings.set_boolean('display-bottom-corners', false);
        settings.set_int('outer-radius', 38);
        Main.overview.show();
        let background;
        const group = Main.layoutManager.overviewGroup;
        await until(() => {
            background = findActor(group, actor => actor instanceof WorkspaceBackground);
            return background && group.has_style_class_name('kara-overview-background');
        }, 'Overview did not apply its background');
        assert(group.get_theme_node().get_background_color().to_string() === '#000000ff',
            'Overview background did not match the panel');
        const search = findActor(group, actor => actor.has_style_class_name?.('search-entry'));
        assert(search?.get_theme_node().get_background_color().to_string() === '#1c1c1eff',
            'Overview search entry did not use the Kara neutral background');
        const thumbnail = findActor(group, actor => actor.has_style_class_name?.('workspace-thumbnail'));
        assert(thumbnail?.get_theme_node().get_background_color().to_string() === '#1c1c1eff',
            'Overview workspace thumbnail did not use the Kara neutral background');
        Main.overview.showApps();
        await until(() => !Main.overview.animationInProgress, 'Overview did not show the app grid');
        const folder = findActor(group, actor => actor.mapped && actor.has_style_class_name?.('app-folder'));
        if (folder) {
            folder.open();
            let dialog;
            await until(() => (dialog = findActor(group, actor =>
                actor.mapped && actor.has_style_class_name?.('app-folder-dialog'))),
            'Overview did not show the app folder');
            assert(dialog.get_theme_node().get_background_color().to_string() === '#1c1c1eff',
                'The open app folder did not use the Kara neutral background');
            folder._dialog.popdown();
            await until(() => !dialog.mapped, 'The app folder did not close');
        }
        settings.set_boolean('style-overview-background', false);
        await until(() => !group.has_style_class_name('kara-overview-background'),
            'Overview did not restore the system background');
        settings.set_boolean('style-overview-background', true);
        const captured = prototype._updateBorderRadius;
        const neighbor = function (...args) {
            captured.apply(this, args);
            this._bgManager.backgroundActor.content.rounded_clip_radius = 7;
        };
        prototype._updateBorderRadius = neighbor;
        await disable();
        assert(prototype._updateBorderRadius === neighbor &&
            background._bgManager.backgroundActor.content.rounded_clip_radius === 7,
        'Disabling in Overview bypassed a later radius patch');
        assert(!background._bin.get_effect('kara-workspace-corners') &&
            !Main.panel.has_style_class_name('kara-overview'),
        'Disabling in Overview left its mask or panel class');
        background._updateBorderRadius();
        assert(!background._bin.get_effect('kara-workspace-corners'),
            'Calling the surviving radius patch recreated a disabled mask');
    } finally {
        prototype._updateBorderRadius = original;
        settings.reset('display-bottom-corners');
        settings.reset('style-overview-background');
        settings.reset('outer-radius');
        Main.overview.hide();
        await until(() => !Main.overview.visible, 'Overview did not close');
    }
}

async function capture(name) {
    const dir = GLib.getenv('KARA_SCREENSHOT_DIR');
    if (!dir)
        return;
    const file = Gio.File.new_for_path(GLib.build_filenamev([dir, `${name}.png`]));
    const stream = file.replace(null, false, Gio.FileCreateFlags.REPLACE_DESTINATION, null);
    await new Promise((resolve, reject) => {
        const screenshot = new Shell.Screenshot();
        screenshot.screenshot(false, stream, (actor, result) => {
            try {
                actor.screenshot_finish(result);
                stream.close(null);
                resolve();
            } catch (error) {
                reject(error);
            }
        });
    });
}
