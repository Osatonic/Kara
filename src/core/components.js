// SPDX-License-Identifier: GPL-3.0-or-later
const nativeVisibility = new Set(['system-power', 'system-battery', 'background-apps']);

export function isConfigurableComponent(id) {
    return !nativeVisibility.has(id);
}
