// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import St from 'gi://St';

function isPanelButton(actor) {
    return actor.reactive &&
        (actor instanceof St.Button || actor.has_style_class_name?.('panel-button'));
}

function containsPoint(actor, x, y) {
    const [left, top] = actor.get_transformed_position();
    const [width, height] = actor.get_transformed_size();
    return x >= left && x < left + width && y >= top && y < top + height;
}

export function styleTopBar(resources, panel, shell, settings, quickSettingsButtons, header) {
    const scopeClass = 'kara-topbar';
    const highlightClass = 'kara-topbar-hover';
    const hoverStyle = 'kara-pointer-hover';
    const hoverClass = 'kara-topbar-hit';
    const scope = [panel._leftBox, panel._centerBox, panel._rightBox];
    let hovered = null;
    let hoverDestroyId = 0;
    let hoverEnabled;

    function buttonAt(x, y) {
        if (!(panel.mapped && containsPoint(panel, x, y)) &&
            !quickSettingsButtons.some(button => button.mapped && containsPoint(button, x, y)))
            return null;

        const picked = shell.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        let candidate = null;
        for (let actor = picked; actor; actor = actor.get_parent()) {
            if (actor === header)
                return shell.source.mapped ? shell.source : null;
            if (quickSettingsButtons.includes(actor))
                return actor;
            if (scope.includes(actor))
                return candidate;
            if (isPanelButton(actor))
                candidate = actor;
        }
        return null;
    }

    const setHovered = button => {
        if (hovered === button)
            return;
        if (hovered) {
            hovered.disconnect(hoverDestroyId);
            hovered.remove_style_pseudo_class(hoverStyle);
            hovered.remove_style_class_name(hoverClass);
        }
        hovered = button;
        if (hovered) {
            hoverDestroyId = hovered.connect('destroy', () => {
                hovered = null;
                hoverDestroyId = 0;
            });
            hovered.add_style_class_name(hoverClass);
            hovered.add_style_pseudo_class(hoverStyle);
        }
    };
    const updateHover = coords => setHovered(hoverEnabled ? buttonAt(...coords) : null);
    const syncHover = () => {
        if (hoverEnabled)
            updateHover(shell.pointerPosition);
        else
            setHovered(null);
    };
    const syncHighlight = () => {
        hoverEnabled = settings.get_boolean('topbar-hover');
        if (hoverEnabled)
            panel.add_style_class_name(highlightClass);
        else
            panel.remove_style_class_name(highlightClass);
        syncHover();
    };
    resources.add(() => {
        setHovered(null);
        panel.remove_style_class_name(highlightClass);
        panel.remove_style_class_name(scopeClass);
    });
    panel.add_style_class_name(scopeClass);
    resources.connect(settings, 'changed::topbar-hover', syncHighlight);
    resources.connect(panel, 'notify::mapped', syncHover);
    for (const button of [...quickSettingsButtons, header])
        resources.connect(button, 'notify::mapped', syncHover);
    for (const section of scope) {
        if (section)
            resources.connect(section, 'notify::allocation', syncHover);
    }
    syncHighlight();

    // The tracker receives motion even while a panel menu owns the grab.
    resources.connect(global.backend.get_cursor_tracker(), 'position-invalidated', syncHover);
    const filter = Clutter.Event.add_filter(shell.stage, event => {
        const type = event.type();
        if (hoverEnabled && (type === Clutter.EventType.ENTER ||
            type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.BUTTON_RELEASE))
            updateHover(event.get_coords());
        return Clutter.EVENT_PROPAGATE;
    });
    resources.add(() => Clutter.Event.remove_filter(filter));
}
