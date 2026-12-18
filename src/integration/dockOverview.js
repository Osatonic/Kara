// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';

export function reserveOverviewDock(resources, overview, dash, host) {
    const controls = dash.get_parent();
    const layout = controls?.layout_manager;
    if (layout?._dash !== dash || typeof controls._onShowAppsButtonToggled !== 'function')
        throw new Error('Unsupported GNOME Overview dash layout');

    // Keep GNOME's layout reservation and Show Apps bindings on the native controls.
    // The host and Dash keep the same allocation limits in both modes.
    const slot = new Clutter.Actor({layout_manager: new Clutter.BinLayout()});
    slot.setMaxSize = () => {};
    const originalIndex = controls.get_children().indexOf(dash);
    // Workspace previews are siblings of the slot and can extend beyond their
    // allocations while animating. Give the dock priority over their paint.
    controls.add_child(slot);
    const heightBinding = host.bind_property('height', slot, 'height',
        GObject.BindingFlags.SYNC_CREATE);
    resources.replace(layout, '_dash', slot);
    const toggle = controls._onShowAppsButtonToggled;
    resources.replace(controls, '_onShowAppsButtonToggled', function () {
        if (overview.visible)
            toggle.call(this);
    });
    resources.add(() => {
        if (dash.get_parent() !== controls) {
            dash.get_parent()?.remove_child(dash);
            controls.insert_child_at_index(dash, originalIndex);
        }
        if (host.get_parent() === slot)
            slot.remove_child(host);
        heightBinding.unbind();
        slot.destroy();
    });
    return slot;
}
