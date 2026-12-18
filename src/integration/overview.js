// SPDX-License-Identifier: GPL-3.0-or-later
import {WorkspaceBackground} from 'resource:///org/gnome/shell/ui/workspace.js';

import {WorkspaceCornerMask} from '../ui/workspaceCornerMask.js';
import {displayCornerGeometry} from '../geometry/corner.js';
import {Lifecycle} from '../core/lifecycle.js';
import {styleFullscreenPreviews} from './fullscreenCorners.js';

export function styleOverview(resources, shell, panel) {
    const group = shell.layout.overviewGroup;
    const syncFullscreenPreviews = styleFullscreenPreviews(resources, shell);
    const backdropClass = 'kara-overview-background';
    resources.add(() => group.remove_style_class_name(backdropClass));
    const workspaces = new Map();
    const prototype = WorkspaceBackground.prototype;
    const updateNativeRadius = prototype._updateBorderRadius;
    let corners = new Map();

    panel.add_style_class_name('kara-overview');
    resources.add(() => panel.remove_style_class_name('kara-overview'));

    function reportCleanup(lifetime) {
        for (const error of lifetime.clear())
            console.error('[Kara] Overview cleanup failed', error);
    }

    function clearWorkspaces() {
        for (const [background, binding] of workspaces) {
            reportCleanup(binding.lifetime);
            if (background._bgManager?.backgroundActor?.content)
                background._updateBorderRadius();
        }
        workspaces.clear();
    }
    resources.add(() => {
        corners.clear();
        clearWorkspaces();
    });

    function update(background, nativeRadius) {
        const content = background._bgManager?.backgroundActor?.content;
        const bin = background._bin;
        const {top = 0, bottom = 0} = corners.get(background._monitorIndex) ?? {};
        if (!content || !bin || (!top && !bottom))
            return;

        let binding = workspaces.get(background);
        if (!binding) {
            const lifetime = new Lifecycle();
            binding = {lifetime, mask: null, top: 0, bottom: 0};
            workspaces.set(background, binding);
            lifetime.add(() => removeMask(binding, bin));
            lifetime.connect(bin, 'notify::allocation', () => resizeMask(binding, bin));
            lifetime.connect(bin, 'destroy', () => {
                workspaces.delete(background);
                reportCleanup(lifetime);
            });
        }

        // GNOME drives its radius to zero as the overview expands onto the
        // desktop. Give that same transition our desktop radius as its endpoint.
        const progress = Math.min(1, Math.max(0, background._stateAdjustment.value));
        const blend = radius => nativeRadius + radius * (1 - progress);
        binding.top = blend(top);
        binding.bottom = blend(bottom);
        const common = Math.min(binding.top, binding.bottom);
        content.rounded_clip_radius = common;
        if (binding.top === binding.bottom) {
            removeMask(binding, bin);
        } else {
            if (!binding.mask) {
                binding.mask = new WorkspaceCornerMask();
                bin.add_effect_with_name('kara-workspace-corners', binding.mask);
            }
            resizeMask(binding, bin);
        }
    }

    function removeMask(binding, bin) {
        if (binding.mask?.get_actor() === bin)
            bin.remove_effect(binding.mask);
        binding.mask = null;
    }

    function resizeMask(binding, bin) {
        if (!binding.mask)
            return;
        const [width, height] = bin.get_size();
        const limit = Math.max(0, Math.min(width, height) / 2);
        binding.mask.update(width, height, binding.top > binding.bottom ? Math.min(binding.top, limit) : 0,
            binding.bottom > binding.top ? Math.min(binding.bottom, limit) : 0);
    }

    if (typeof updateNativeRadius === 'function')
        resources.replace(prototype, '_updateBorderRadius', function () {
            updateNativeRadius.call(this);
            const content = this._bgManager?.backgroundActor?.content;
            if (content && corners.size)
                update(this, content.rounded_clip_radius);
        });

    function visit(actor) {
        if (actor instanceof WorkspaceBackground)
            actor._updateBorderRadius();
        else
            actor.get_children().forEach(visit);
    }

    return options => {
        syncFullscreenPreviews(options);
        if (options.overviewBackground)
            group.add_style_class_name(backdropClass);
        else
            group.remove_style_class_name(backdropClass);

        const active = shell.overview.visible && !shell.session.isLocked && !shell.session.isGreeter;
        const next = new Map();
        if (active && typeof updateNativeRadius === 'function') {
            for (const monitor of shell.layout.monitors) {
                if (shell.display.get_monitor_in_fullscreen(monitor.index))
                    continue;
                const geometry = displayCornerGeometry(shell, monitor, options);
                if (geometry.top || geometry.bottom)
                    next.set(monitor.index, geometry);
            }
        }
        if (next.size === corners.size && [...next].every(([index, {top, bottom}]) =>
            top === corners.get(index)?.top && bottom === corners.get(index)?.bottom))
            return;

        corners.clear();
        clearWorkspaces();
        corners = next;
        if (corners.size)
            visit(group);
    };
}
