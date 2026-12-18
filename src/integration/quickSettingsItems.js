// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {isConfigurableComponent} from '../core/components.js';
import {Lifecycle} from '../core/lifecycle.js';
import {quickSettingsAccent} from './accent.js';

export function bindQuickSettingsItems(resources, adapter, changed) {
    const {source, menu, root, colorPickerButton} = adapter;
    const grid = menu._grid;
    const decorations = new Lifecycle();
    const removals = new Lifecycle();
    const parkedItems = new Map();
    const styleStates = new Map();
    const splitStyles = new WeakSet();
    const decorated = new WeakSet();
    const pointerHover = new Set();
    const observed = new Map();
    let catalogDirty = true;
    let previousHidden = null;
    const invalidateCatalog = () => {
        catalogDirty = true;
        changed();
    };
    const parked = new Clutter.Actor({visible: false, reactive: false});
    root.add_child(parked);
    const splitToggles = () => [
        source._network?._wirelessToggle,
        source._bluetooth?.quickSettingsItems?.[0],
        source._powerProfiles?.quickSettingsItems?.[0],
    ];
    const syncSplitHover = coords => {
        if (!menu.isOpen && !pointerHover.size)
            return;
        const [x, y] = coords;
        const hovered = new Set();
        for (const toggle of menu.isOpen ? splitToggles() : []) {
            const [body, , arrow] = toggle?.child?.get_children() ?? [];
            for (const button of [body, arrow]) {
                if (!button?.visible || !button.mapped || !button.reactive)
                    continue;
                const [left, top] = button.get_transformed_position();
                const [width, height] = button.get_transformed_size();
                if (x >= left && x < left + width && y >= top && y < top + height)
                    hovered.add(button);
            }
        }

        for (const button of pointerHover) {
            if (!hovered.has(button)) {
                button.remove_style_pseudo_class('hover');
                pointerHover.delete(button);
            }
        }
        for (const button of hovered) {
            if (!button.has_style_pseudo_class('hover')) {
                button.add_style_pseudo_class('hover');
                pointerHover.add(button);
            }
        }
    };
    resources.add(() => {
        for (const signals of observed.values())
            signals.clear();
        observed.clear();
        for (const item of parkedItems.keys())
            restoreItem(item);
        for (const error of decorations.clear())
            console.error('[Kara] Quick Settings decoration cleanup failed', error);
        for (const error of removals.clear())
            console.error('[Kara] Quick Settings removal cleanup failed', error);
        for (const [item, state] of styleStates) {
            item.remove_style_class_name('kara-inactive');
            for (const error of state.clear())
                console.error('[Kara] Button style cleanup failed', error);
        }
        styleStates.clear();
        for (const item of pointerHover)
            item.remove_style_pseudo_class('hover');
        pointerHover.clear();
        if (!parked.get_n_children())
            parked.destroy();
    });
    resources.connect(grid, 'child-added', invalidateCatalog);
    resources.connect(grid, 'child-removed', invalidateCatalog);

    const forgetItem = item => {
        const record = parkedItems.get(item);
        if (!record)
            return;
        parkedItems.delete(item);
        item.disconnect(record.visibleSignal);
        item.disconnect(record.destroySignal);
    };
    resources.connect(parked, 'child-removed', (_, item) => {
        forgetItem(item);
        invalidateCatalog();
    });

    const restoreItem = item => {
        const record = parkedItems.get(item);
        if (!record)
            return;
        if (item.get_parent() !== parked) {
            forgetItem(item);
            return;
        }

        const {parent, previous, next, index, span, visible} = record;
        forgetItem(item);
        parked.remove_child(item);
        if (!parent || parent.is_destroyed?.())
            return;
        if (next?.get_parent() === parent)
            parent.insert_child_below(item, next);
        else if (previous?.get_parent() === parent)
            parent.insert_child_above(item, previous);
        else
            parent.insert_child_at_index(item, Math.min(index, parent.get_n_children()));
        if (parent === grid && span !== null)
            grid.layout_manager.child_set_property(grid, item, 'column-span', span);
        if (item.visible !== visible)
            item.visible = visible;
    };

    const parkItem = item => {
        const parent = item.get_parent();
        if (!parent || parent === parked || parkedItems.has(item))
            return;
        const children = parent.get_children();
        const index = children.indexOf(item);
        const layout = parent === grid ? grid.layout_manager : null;
        const span = layout ? layout.get_child_meta(grid, item).columnSpan : null;
        parkedItems.set(item, {
            parent,
            previous: item.get_previous_sibling(),
            next: item.get_next_sibling(),
            index,
            span,
            visible: item.visible,
        });
        const record = parkedItems.get(item);
        record.visibleSignal = item.connect('notify::visible', () => {
            record.visible = item.visible;
        });
        record.destroySignal = item.connect('destroy', () => {
            forgetItem(item);
            invalidateCatalog();
        });

        if (!removalsParents.has(parent)) {
            removalsParents.add(parent);
            const removeChild = parent.remove_child;
            removals.replace(parent, 'remove_child', child => {
                if (parkedItems.get(child)?.parent === parent && child.get_parent() === parked) {
                    parked.remove_child(child);
                    return;
                }
                return removeChild.call(parent, child);
            });
        }

        parent.remove_child(item);
        const visible = record.visible;
        parked.add_child(item);
        if (item.visible !== visible)
            item.visible = visible;
    };
    const removalsParents = new WeakSet();

    const row = source._system?._systemItem?.child;
    const original = row?.get_children() ?? [];
    const systemIds = new WeakMap();
    const identify = item => {
        if (item === colorPickerButton)
            return 'color-picker';
        if (item._settingsApp !== undefined)
            return 'system-settings';
        return ({
            'screenshooter-symbolic': 'system-screenshot',
            'system-lock-screen-symbolic': 'system-lock',
            'system-shutdown-symbolic': 'system-power',
        })[item.icon_name];
    };
    const rank = ['color-picker', 'system-screenshot', 'system-settings', 'system-lock', 'system-power'];
    const register = () => {
        for (const item of row.get_children()) {
            const id = identify(item);
            if (id)
                systemIds.set(item, id);
        }
        invalidateCatalog();
    };
    const order = () => {
        if (!row)
            return;
        const children = row.get_children();
        const managed = children.filter(item => systemIds.has(item))
            .sort((a, b) => rank.indexOf(systemIds.get(a)) - rank.indexOf(systemIds.get(b)));
        const tail = children.slice(children.length - managed.length);
        if (tail.every((item, index) => item === managed[index]))
            return;
        for (const item of managed)
            row.set_child_above_sibling(item, null);
    };
    if (row) {
        resources.connect(row, 'child-added', register);
        resources.connect(row, 'child-removed', invalidateCatalog);
        register();
        // Restore parked buttons before undoing our ordering. Only move
        // the system actions, using their surviving native neighbours.
        resources.add(() => {
            for (const item of parkedItems.keys())
                restoreItem(item);
            for (let i = original.length - 1; i >= 0; i--) {
                const item = original[i];
                if (item === colorPickerButton || !systemIds.has(item) || item.get_parent() !== row)
                    continue;
                const next = original.slice(i + 1).find(child => child.get_parent() === row);
                if (next)
                    row.set_child_below_sibling(item, next);
            }
        });
    }

    const powerToggle = source._system?._systemItem?.powerToggle;
    const knownComponents = () => {
        return new Map([
            [powerToggle, 'system-battery'],
            [source._network?._wirelessToggle, 'network'],
            [source._bluetooth?.quickSettingsItems?.[0], 'bluetooth'],
            [source._powerProfiles?.quickSettingsItems?.[0], 'power-profiles'],
            [source._volumeOutput?.quickSettingsItems?.[0], 'volume-output'],
            [source._volumeInput?.quickSettingsItems?.[0], 'volume-input'],
            [source._brightness?.quickSettingsItems?.[0], 'brightness'],
            [source._rfkill?.quickSettingsItems?.[0], 'airplane-mode'],
            [source._darkMode?.quickSettingsItems?.[0], 'dark-mode'],
            [source._doNotDisturb?.quickSettingsItems?.[0], 'do-not-disturb'],
            [source._autoRotate?.quickSettingsItems?.[0], 'auto-rotate'],
            [source._nightLight?.quickSettingsItems?.[0], 'night-light'],
            [source._backgroundApps?.quickSettingsItems?.[0], 'background-apps'],
            [source._backlight?.quickSettingsItems?.[0], 'keyboard-brightness'],
        ]);
    };
    const bindSplitStyle = toggle => {
        if (!toggle?.hasMenu || splitStyles.has(toggle))
            return;
        const [body, , arrow] = toggle.child?.get_children() ?? [];
        if (!body || !arrow)
            return;

        splitStyles.add(toggle);
        const state = new Lifecycle();
        const initialStyle = arrow.style ?? '';
        let appliedStyle = null;
        let updating = false;
        const restore = () => {
            if (appliedStyle && arrow.style === appliedStyle) {
                updating = true;
                arrow.style = initialStyle;
                updating = false;
            }
            appliedStyle = null;
        };
        const update = () => {
            if (updating)
                return;
            if (!toggle.checked && !body.checked) {
                restore();
                return;
            }
            if (appliedStyle && arrow.style !== appliedStyle)
                return;

            const color = body.get_theme_node().get_background_color();
            const lighten = arrow.has_style_pseudo_class('hover');
            const channels = [color.red, color.green, color.blue].map(channel =>
                Math.round(channel + (255 - channel) * (lighten ? 0.08 : 0)));
            const fill = `rgb(${channels.join(', ')})`;
            const prefix = initialStyle && !initialStyle.trimEnd().endsWith(';')
                ? `${initialStyle};` : initialStyle;
            appliedStyle = `${prefix} background-color: ${fill}; background-image: none;`;
            updating = true;
            arrow.style = appliedStyle;
            updating = false;
        };
        state.connect(toggle, 'notify::checked', update);
        state.connect(body, 'notify::checked', update);
        state.connect(body, 'style-changed', update);
        state.connect(arrow, 'notify::hover', update);
        state.connect(arrow, 'style-changed', update);
        state.connect(arrow, 'destroy', restore);
        decorations.add(() => {
            restore();
            for (const error of state.clear())
                console.error('[Kara] Split button style cleanup failed', error);
        });
        update();
    };
    const idFor = (item, known) => {
        const id = known.get(item) ?? systemIds.get(item);
        if (id)
            return id;

        const name = item.accessible_name || item.title || item._title?.text ||
            item._label?.text || item.icon_name || item.name || item.get_name?.() || '';
        if (!name)
            return null;
        const slug = name.normalize('NFKD').toLowerCase()
            .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
            .replace(/^-|-$/g, '');
        return slug ? `extension:${slug}` : null;
    };

    const syncMenuItems = (hiddenComponents = []) => {
        if (!catalogDirty && previousHidden.length === hiddenComponents.length &&
            previousHidden.every((id, index) => id === hiddenComponents[index]))
            return null;
        catalogDirty = false;
        previousHidden = hiddenComponents;
        const systemButtons = row?.get_children() ?? [];
        const known = knownComponents();
        const hidden = new Set(hiddenComponents.filter(isConfigurableComponent));
        for (const item of [...parkedItems.keys()]) {
            if (!hidden.has(idFor(item, known)))
                restoreItem(item);
        }

        const toggles = splitToggles();
        for (const toggle of toggles) {
            if (!toggle || decorated.has(toggle))
                continue;
            toggle.add_style_class_name('kara-split');
            decorations.add(() => toggle.remove_style_class_name('kara-split'));
            decorated.add(toggle);
            bindSplitStyle(toggle);
        }
        const shutdown = systemButtons.find(button => button.icon_name === 'system-shutdown-symbolic');
        for (const item of [...toggles, shutdown]) {
            const box = item?.menu?.box;
            if (!box || decorated.has(box))
                continue;
            box.add_style_class_name('kara-submenu');
            decorations.add(() => box.remove_style_class_name('kara-submenu'));
            decorated.add(box);
        }

        for (const item of grid.get_children()) {
            const box = item.menu?.box;
            if (!box || !item.find_property?.('checked') ||
                box.has_style_class_name('kara-toggle-header'))
                continue;
            box.add_style_class_name('kara-toggle-header');
            const icon = item.menu._headerIcon;
            let original = icon?.style;
            let applied = null;
            const syncHeader = () => {
                if (!icon)
                    return;
                if (icon.style !== applied)
                    original = icon.style;
                const base = original ? original.trimEnd().replace(/;?$/, ';') : '';
                const color = item.checked ? quickSettingsAccent(adapter.context).tileFill : '#ffffff';
                applied = `${base} color: ${color};`;
                if (icon.style !== applied)
                    icon.style = applied;
            };
            const lifetime = new Lifecycle();
            decorations.add(() => lifetime.clear());
            lifetime.connect(item, 'notify::checked', syncHeader);
            lifetime.connect(adapter.context, 'changed', syncHeader);
            lifetime.add(() => {
                if (icon && icon.style === applied)
                    icon.style = original;
                box.remove_style_class_name('kara-toggle-header');
            });
            lifetime.connect(box, 'destroy', () => lifetime.clear());
            lifetime.connect(item, 'destroy', () => lifetime.clear());
            syncHeader();
        }

        const candidates = [
            ...grid.get_children(),
            ...(row?.get_children().filter(item => item instanceof St.Button) ?? []),
            ...parkedItems.keys(),
        ];
        const styledCandidates = new Set(candidates);
        const collectChildren = actor => {
            for (const child of actor.get_children?.() ?? []) {
                styledCandidates.add(child);
                collectChildren(child);
            }
        };
        collectChildren(grid);
        if (row && !grid.contains(row))
            collectChildren(row);
        for (const item of parkedItems.keys())
            collectChildren(item);
        for (const [actor, signals] of observed) {
            if (!styledCandidates.has(actor)) {
                signals.clear();
                observed.delete(actor);
            }
        }
        const catalogItems = new Set(candidates);
        for (const actor of styledCandidates) {
            if (actor === row || observed.has(actor))
                continue;
            const signals = new Lifecycle();
            observed.set(actor, signals);
            signals.connect(actor, 'child-added', invalidateCatalog);
            signals.connect(actor, 'child-removed', invalidateCatalog);
            if (catalogItems.has(actor)) {
                for (const property of ['accessible-name', 'title', 'icon-name']) {
                    if (actor.find_property?.(property))
                        signals.connect(actor, `notify::${property}`, invalidateCatalog);
                }
            }
            signals.connect(actor, 'destroy', () => {
                observed.delete(actor);
                signals.clear();
                invalidateCatalog();
            });
        }
        for (const [item, state] of styleStates) {
            if (styledCandidates.has(item))
                continue;
            item.remove_style_class_name('kara-inactive');
            styleStates.delete(item);
            for (const error of state.clear())
                console.error('[Kara] Button style cleanup failed', error);
        }
        for (const item of styledCandidates) {
            if (!(item instanceof St.Button) ||
                !['quick-toggle', 'icon-button', 'button'].some(name => item.has_style_class_name(name)))
                continue;
            if (!styleStates.has(item)) {
                const state = new Lifecycle();
                const update = () => {
                    if (!item.reactive || item.has_style_pseudo_class('checked'))
                        item.remove_style_class_name('kara-inactive');
                    else
                        item.add_style_class_name('kara-inactive');
                };
                state.connect(item, 'notify::reactive', update);
                const property = item.find_property('checked');
                if (property)
                    state.connect(item, 'notify::checked', update);
                state.connect(item, 'destroy', () => {
                    item.remove_style_class_name('kara-inactive');
                    styleStates.delete(item);
                    state.clear();
                });
                state.update = update;
                styleStates.set(item, state);
            }
            styleStates.get(item).update();
        }
        const available = new Map();
        const groups = Object.create(null);
        for (const item of candidates) {
            const id = idFor(item, known);
            if (!id || !isConfigurableComponent(id))
                continue;
            const title = item.accessible_name || item.title || item._title?.text ||
                item._label?.text || item.icon_name || item.name || id;
            available.set(id, title);
            const parent = parkedItems.get(item)?.parent ?? item.get_parent();
            if (parent === row)
                groups[id] = 'actions';
            else if (item.slider)
                groups[id] = 'sliders';
            if (hidden.has(id) && item.get_parent() !== parked)
                parkItem(item);
        }
        order();
        return {available: [...available], groups};
    };

    return {syncMenuItems, syncSplitHover};
}
