// SPDX-License-Identifier: GPL-3.0-or-later
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';

export function styleApplicationGrid(resources, shell, settings) {
    const overview = shell.overview;
    const controls = overview._overview?.controls;
    const state = controls?._stateAdjustment;
    const dash = overview.dash;
    const button = dash?.showAppsButton;
    const launcher = dash?._showAppsIcon;
    if (!state || !controls.appDisplay || !button || !launcher ||
        typeof state.ease !== 'function' || typeof overview.show !== 'function')
        return;
    const nativeLauncherVisible = launcher.visible;

    resources.bindFeature(settings, 'disable-application-grid', lifetime => {
        const {WINDOW_PICKER, APP_GRID} = ControlsState;
        const show = overview.show;
        const ease = state.ease;
        const upper = state.upper;
        let restoreLauncher = launcher.visible;
        lifetime.add(() => {
            if (state.upper === WINDOW_PICKER)
                state.upper = upper;
            const showLauncher = dash.has_style_class_name('kara-dock')
                ? settings.get_boolean('dock-show-applications') : restoreLauncher || nativeLauncherVisible;
            if (showLauncher && !launcher.visible)
                launcher.visible = true;
        });
        lifetime.replace(overview, 'show', function (target, ...args) {
            return show.call(this, target === APP_GRID ? WINDOW_PICKER : target, ...args);
        });
        // The native button, keyboard shortcuts and swipe completion all ease this adjustment.
        lifetime.replace(state, 'ease', function (target, ...args) {
            return ease.call(this, target === APP_GRID ? WINDOW_PICKER : target, ...args);
        });
        lifetime.connect(launcher, 'notify::visible', () => {
            if (launcher.visible) {
                restoreLauncher = true;
                launcher.hide();
            }
        });
        const uncheck = () => {
            if (button.checked)
                button.checked = false;
        };
        lifetime.connect(button, 'notify::checked', uncheck);

        const focus = shell.stage.get_key_focus();
        if (focus && controls.appDisplay.contains(focus))
            overview.searchEntry?.grab_key_focus();
        state.upper = WINDOW_PICKER;
        if (state.value > WINDOW_PICKER)
            state.value = WINDOW_PICKER;
        uncheck();
        launcher.hide();
    });
}
