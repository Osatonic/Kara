// SPDX-License-Identifier: GPL-3.0-or-later
export function activationMode(settings) {
    const key = 'panel-opening-method';
    if (settings.get_user_value(key) === null) {
        const hasLegacySwitches = settings.get_user_value('open-on-click') !== null ||
            settings.get_user_value('open-on-hover') !== null;
        const hover = hasLegacySwitches
            ? !settings.get_boolean('open-on-click') && settings.get_boolean('open-on-hover')
            : settings.get_string('activation-mode') === 'hover';
        settings.set_string(key, hover ? 'hover' : 'click');
    }
    return settings.get_string(key);
}
