// SPDX-License-Identifier: GPL-3.0-or-later
export function innerRadius(settings) {
    if (settings.get_user_value('inner-radius') === null &&
        settings.get_user_value('context-inner-radius') !== null)
        settings.set_int('inner-radius', settings.get_int('context-inner-radius'));
    return settings.get_int('inner-radius');
}
