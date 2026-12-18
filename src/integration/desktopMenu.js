// SPDX-License-Identifier: GPL-3.0-or-later
import St from 'gi://St';
import {BackgroundMenu} from 'resource:///org/gnome/shell/ui/backgroundMenu.js';
import {PopupAnimation} from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {Lifecycle} from '../core/lifecycle.js';
import {animationsEnabled, bindReveal} from '../ui/surfaceReveal.js';

export function styleDesktopMenus(resources, shell, settings) {
    const group = shell.layout.uiGroup;
    if (!group)
        return;
    const menus = new Map();
    const bind = actor => {
        const menu = actor._delegate;
        if (!(menu instanceof BackgroundMenu) || menus.has(actor) ||
            typeof actor.open !== 'function' || typeof actor.close !== 'function' ||
            !actor._muteInput || !actor._muteKeys)
            return;

        const lifetime = new Lifecycle();
        const {sourceActor} = menu;
        const reveal = bindReveal(lifetime, shell, settings, actor, actor,
            () => shell.layout.findMonitorForActor(sourceActor), {
                getEdge: () => actor.arrowSide === St.Side.BOTTOM ? 'bottom' : 'top',
                getAnchorX: () => sourceActor.get_transformed_position()[0],
                surfaceName: 'kara-desktop-menu-surface',
            });
        const nativeOpen = actor.open;
        const nativeClose = actor.close;
        let destroyed = false;
        let styled = false;
        let pendingClose = null;
        const finishClose = () => {
            const callback = pendingClose;
            pendingClose = null;
            reveal.reset();
            return nativeClose.call(actor, PopupAnimation.NONE, callback);
        };
        lifetime.add(() => {
            if (destroyed)
                return;
            if (styled && menu.isOpen)
                menu.close({animate: false});
            else if (pendingClose)
                finishClose();
            actor.remove_style_class_name('kara-desktop-menu');
        });
        lifetime.replace(actor, 'open', (animation, callback) => {
            styled = true;
            pendingClose = null;
            actor.add_style_class_name('kara-desktop-menu');
            nativeOpen.call(actor, PopupAnimation.NONE, callback);
            reveal.move(true, animation === PopupAnimation.NONE ? {duration: 0} : {});
        });
        lifetime.replace(actor, 'close', (animation, callback) => {
            if (!styled || !actor.visible)
                return nativeClose.call(actor, animation, callback);
            if (animation === PopupAnimation.NONE || !animationsEnabled(settings, shell)) {
                pendingClose = callback ?? pendingClose;
                return finishClose();
            }
            if (pendingClose)
                return undefined;
            pendingClose = callback ?? (() => {});
            actor._muteInput.enabled = true;
            actor._muteKeys.enabled = true;
            reveal.move(false, {onComplete: finishClose});
            return undefined;
        });
        lifetime.connect(actor, 'notify::visible', () => {
            if (!actor.visible) {
                reveal.reset();
                styled = false;
                actor.remove_style_class_name('kara-desktop-menu');
            }
        });
        lifetime.connect(actor, 'destroy', () => {
            destroyed = true;
            reveal.markDestroyed();
            menus.delete(actor);
            lifetime.clear();
        });
        menus.set(actor, lifetime);
    };

    resources.add(() => {
        for (const lifetime of menus.values())
            lifetime.clear();
        menus.clear();
    });
    resources.connect(group, 'child-added', (_, actor) => bind(actor));
    for (const actor of group.get_children())
        bind(actor);
}
