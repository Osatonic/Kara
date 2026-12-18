// SPDX-License-Identifier: GPL-3.0-or-later
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Controller} from './src/core/controller.js';
import {migrateLegacySettings} from './src/core/settingsMigration.js';

export default class Kara extends Extension {
    enable() {
        migrateLegacySettings(this);
        this._controller = new Controller(this.getSettings());
        try {
            this._controller.enable();
        } catch (error) {
            this.disable();
            console.error('[Kara] Enable failed; restored GNOME Quick Settings', error);
            throw error;
        }
    }

    disable() {
        this._controller?.disable();
        this._controller = null;
    }
}
