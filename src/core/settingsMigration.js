// SPDX-License-Identifier: GPL-3.0-or-later
import {activationMode} from './activation.js';
import {innerRadius} from './appearance.js';

const IMPORTED = 'legacy-settings-imported';
const LEGACY_SCHEMA = 'org.gnome.shell.extensions.kara.legacy';
const generatedKeys = new Set(['available-components', 'available-component-groups']);

export function migrateLegacySettings(extension) {
    const settings = extension.getSettings();
    if (settings.get_boolean(IMPORTED))
        return;

    // Resolve Kara's own aliases before importing equivalent Edge Island keys.
    if (['activation-mode', 'open-on-click', 'open-on-hover'].some(key => settings.get_user_value(key) !== null))
        activationMode(settings);
    innerRadius(settings);

    const legacy = extension.getSettings(LEGACY_SCHEMA);
    let complete = true;
    for (const key of legacy.settings_schema.list_keys()) {
        if (generatedKeys.has(key) || settings.get_user_value(key) !== null)
            continue;

        const value = legacy.get_user_value(key);
        if (value !== null && !settings.set_value(key, value))
            complete = false;
    }

    if (complete)
        settings.set_boolean(IMPORTED, true);
}
