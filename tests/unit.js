// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {bindLevelMotion} from '../src/integration/levelMotion.js';
import {Spring} from '../src/animation/spring.js';
import {IslandState, State} from '../src/animation/state.js';
import {activationMode} from '../src/core/activation.js';
import {innerRadius} from '../src/core/appearance.js';
import {Lifecycle} from '../src/core/lifecycle.js';
import {migrateLegacySettings} from '../src/core/settingsMigration.js';
import {containsCorner, corner, displayCornerGeometry, traceCorner} from '../src/geometry/corner.js';

import {dockIntent, dockPickBands, dockRect} from '../src/geometry/dock.js';

function assert(assertion, failure) {
    if (!assertion)
        throw new Error(failure);
}

function near(a, b, epsilon = 1e-8) {
    return Math.abs(a - b) <= epsilon;
}

for (const damping of [18, 25]) {
    const slow = new Spring(damping);
    const fast = new Spring(damping);
    slow.target = fast.target = 300;
    for (let i = 0; i < 6; i++)
        slow.step(1 / 60);
    for (let i = 0; i < 24; i++)
        fast.step(1 / 240);
    assert(near(slow.value, fast.value) && near(slow.velocity, fast.velocity),
        'Different frame rates produced different physics substeps');

    const oldVelocity = slow.velocity;
    const oldValue = slow.value;
    slow.target = 0;
    assert(slow.velocity === oldVelocity && slow.value === oldValue, 'Retarget discarded momentum');
    for (let i = 0; i < 200; i++)
        slow.step([1 / 144, 1 / 60, 2][i % 3]);
    assert(slow.value === 0 && slow.velocity === 0, 'Spring failed to settle after a frame stall');
}

const overshoot = new Spring();
overshoot.target = 300;
let peak = 0;
for (let i = 0; i < 250; i++) {
    overshoot.step(1 / 144);
    peak = Math.max(peak, overshoot.value);
}
assert(peak > 300 && peak < 320 && overshoot.value === 300, 'Expected natural size overshoot');

const slider = new Spring(25, true);
slider.target = 850;
for (let i = 0; i < 12; i++)
    slider.step(1 / 120);
assert(slider.value > 0 && slider.value < 850 && slider.velocity > 0, 'Slider did not accelerate');
const previousVelocity = slider.velocity;
slider.target = 120;
assert(slider.velocity === previousVelocity, 'Slider retarget restarted the spring');
for (let i = 0; i < 160; i++) {
    const previous = slider.value;
    slider.step(1 / 144);
    assert(slider.value >= 120 && slider.value <= previous, 'Slider reversed with overshoot');
}
assert(slider.value === 120 && slider.velocity === 0, 'Slider did not settle exactly');

{
    const signals = new Map();
    const level = {value: 0, _value: 0, maximumValue: 1.5, queue_repaint() {},
        connect_after(name, callback) { signals.set('after-' + name, callback); }};
    let animated = true;
    const motion = bindLevelMotion({connect(_, name, callback) { signals.set(name, callback); },
        add() {}}, level, () => animated, () => {});
    const paint = () => {
        signals.get('repaint')();
        const shown = level._value;
        signals.get('after-repaint')();
        assert(level._value === level.value, 'Painting changed the native level');
        return shown;
    };
    level.value = level._value = 1.5;
    motion.update();
    assert(motion.step(0.08) && near(paint(), 1.125), 'Incorrect level at half duration');
    level.value = level._value = 0.5;
    motion.update();
    assert(near(paint(), 1.125), 'Level jumped on reversal');
    assert(!motion.step(0.16) && paint() === 0.5, 'Level did not finish in 160 ms');
    level.maximumValue = 1;
    level.value = level._value = 0.8;
    motion.update();
    assert(near(paint(), 0.5 / 1.5), 'Changing range jumped the visible fill');
    assert(!motion.step(0.16) && near(paint(), 0.8), 'New range missed its target');
    animated = false;
    level.value = level._value = 1;
    motion.update();
    assert(!motion.step(0) && paint() === 1, 'Direct input did not snap');
}

{
    const primary = {index: 0, x: -120, y: 80, width: 120, height: 100};
    const secondary = {index: 1, x: 0, y: -50, width: 500, height: 300};
    const shell = {monitor: primary, panel: {mapped: true},
        panelRect: {y: 80, height: 31.5}, scale: 2};
    const options = {topCorners: true, bottomCorners: true, outerRadius: 22};
    const main = displayCornerGeometry(shell, primary, options);
    const other = displayCornerGeometry(shell, secondary, options);
    assert(main.topY === 112 && main.bottomY === 180 && main.top === 34 && main.bottom === 34,
        'Primary monitor radius did not fit its work area below the panel');
    assert(other.topY === -50 && other.bottomY === 250 && other.top === 44 && other.bottom === 44,
        'Secondary monitor inherited the primary panel offset');
    shell.panel.mapped = false;
    assert(displayCornerGeometry(shell, primary, options).topY === primary.y,
        'Hidden panel left a gap above the desktop corners');
}

{
    const monitor = {x: -1200, y: 180, width: 1200, height: 900};
    const rect = dockRect(monitor, 399.5, 65.5);
    assert(rect.x === -800 && rect.y === 1014 && rect.width === 400 && rect.height === 66,
        'Dock geometry ignored the monitor origin');
    const decide = overrides => dockIntent({monitor, rect, pointer: [-600, 500],
        window: {x: -1200, y: 210, width: 1200, height: 870},
        blocked: false, held: false, hovered: false, ...overrides});
    assert(decide({}) === 'hide', 'Dock overlapped the focused window by default');
    assert(decide({pointer: [-600, 1079]}) === 'hold', 'Lower edge did not reveal the dock');
    assert(decide({pointer: [-1000, 1079]}) === 'hide', 'Pointer outside the dock activated it');
    assert(decide({pointer: [-600, 1020], hovered: true}) === 'hold', 'Shown dock lost hover');
    assert(decide({held: true}) === 'hold', 'Drag or keyboard focus did not hold the dock');
    assert(decide({held: true, hovered: true, blocked: true}) === 'hide',
        'Fullscreen dock could capture input');
    const windowAt = (x, width) => ({x, y: 1015, width, height: 65});
    assert(decide({window: windowAt(-800, 119)}) === 'show',
        'Dock hid below 30 percent overlap');
    assert(decide({window: windowAt(-800, 119), smartHide: false}) === 'hide' &&
        decide({window: null, smartHide: false}) === 'hide',
    'Bottom edge only mode opened the dock without a pointer trigger');
    assert(decide({pointer: [-600, 1079], smartHide: false}) === 'hold' &&
        decide({hovered: true, smartHide: false}) === 'hold',
    'Bottom edge only mode lost its reveal or hover trigger');
    assert(decide({window: windowAt(-800, 120)}) === 'hide',
        'Dock stayed visible at 30 percent overlap');
    assert(decide({window: windowAt(-900, 200)}) === 'show',
        'Dock counted window width outside its bounds');
    assert(decide({window: {x: -800, y: 500, width: 400, height: 514}}) === 'show',
        'Touching boundaries were treated as overlap');
    const bands = dockPickBands({x: 10, y: 20, width: 100, height: 40, radius: 16});
    assert(bands[0].x1 === 26 && bands[0].x2 === 94 && bands.at(-1).x1 === 10 &&
        bands.at(-1).y2 === 60, 'Dock picking escaped the rounded reveal contour');
    assert(dockPickBands({x: 10, y: 20, width: 0, height: 0, radius: 0}).length === 0,
        'Collapsed dock retained its pick region');
}

const state = new IslandState();
state.request(true);
assert(state.value === State.DISABLED, 'Disabled state accepted an open request');
state.enable();
state.request(true);
assert(state.value === State.OPENING, 'Opening transition missing');
state.request(false);
assert(state.value === State.CLOSING, 'Opening could not reverse');
state.request(true);
state.settle();
assert(state.value === State.EXPANDED, 'Reversal did not settle expanded');
state.request(false);
state.settle();
assert(state.value === State.COLLAPSED, 'Close did not settle collapsed');

const anchor = {x: -1018, y: 8.5, width: 1016, height: 561.5};
const triggerWidth = 116;
const open = {width: 360, height: 572};
for (const progress of [-0.05, 0, 0.1, 0.55, 1, 1.18]) {
    const shape = corner(anchor, {width: triggerWidth + (open.width - triggerWidth) * progress,
        height: open.height * progress, inner: 28, top: 14, side: 14});
    assert(near(shape.x + shape.width + shape.top, -2) && shape.y === anchor.y,
        'Shape drifted from the actual panel edge');
    assert(shape.width + shape.top <= anchor.width && shape.height + shape.side <= anchor.height,
        'Flare left the available area below the panel');
    if (progress <= 0)
        assert(shape.height === 0 && shape.side === 0 && shape.top === 0,
            'Collapsed island left a visible contour');
    assert(shape.inner + shape.top <= shape.height && shape.inner + shape.side <= shape.width,
        'Corner radii overlap');
    const arcs = [];
    traceCorner({
        moveTo() {},
        lineTo() {},
        arc(...args) { arcs.push(['convex', ...args]); },
        arcNegative(...args) { arcs.push(['concave', ...args]); },
        closePath() {},
    }, shape);
    assert(arcs.filter(([type]) => type === 'concave').length ===
        Number(shape.top > 0) + Number(shape.side > 0), 'Missing concave arcs');
    assert(arcs.filter(([type]) => type === 'convex').length === Number(progress > 0), 'Unexpected convex arc');
}

const hit = {x: 100, y: 20, width: 80, height: 40, top: 10, side: 6, inner: 12};
for (const [point, inside] of [[[111, 59], false], [[120, 57], true],
    [[105, 21], true], [[101, 28], false], [[189, 62], true], [[184, 65], false]])
    assert(containsCorner(hit, point) === inside, 'Incorrect contour hit at ' + point);

const lifecycle = new Lifecycle();
const original = {method() { return true; }};
const object = Object.create(original);
lifecycle.replace(object, 'method', () => false);
const order = [];
lifecycle.add(() => order.push(1));
lifecycle.add(() => { throw new Error('Simulated failure'); });
lifecycle.add(() => order.push(2));
assert(!object.method(), 'Patch was not applied');
assert(lifecycle.clear().length === 1, 'Cleanup lost a failure');
assert(order.join() === '2,1' && object.method === original.method, 'Rollback did not run in reverse');
assert(lifecycle.clear().length === 0, 'Rollback was not idempotent');

// An extension can keep a reference to our method until its own disable().
const receiver = {base: 9, method(n) { return this.base + n; }};
const nativeMethod = receiver.method;
let calls = 0;
const earlier = function (n) { return nativeMethod.call(this, n) * 2; };
receiver.method = earlier;
lifecycle.replace(receiver, 'method', function (n) {
    calls++;
    return earlier.call(this, n) + 1;
});
const captured = receiver.method;
assert(receiver.method(1) === 21, 'Patch lost an earlier extension');
const later = function (n) { return captured.call(this, n) + 3; };
receiver.method = later;
lifecycle.clear();
assert(receiver.method === later && receiver.method(1) === 23 && calls === 1,
    'Later extension still called disabled Kara code');
receiver.method = captured;
assert(receiver.method.call({base: 4}, 3) === 14 && calls === 1,
    'Restoring a captured method revived disabled Kara code');

const settings = Gio.Settings.new('org.gnome.shell.extensions.kara');
const legacyId = 'org.gnome.shell.extensions.kara.legacy';
const legacy = Gio.Settings.new(legacyId);
const extension = {getSettings: id => id ? Gio.Settings.new(id) : settings};
legacy.set_int('expanded-width', 420);
legacy.set_int('outer-radius', 18);
legacy.set_int('context-inner-radius', 24);
legacy.set_boolean('open-on-click', false);
legacy.set_boolean('open-on-hover', true);
legacy.set_strv('hidden-components', ['network']);
legacy.set_value('available-components', new GLib.Variant('a(ss)', [['old', 'Old device']]));
settings.set_int('expanded-width', 500);

migrateLegacySettings(extension);
assert(settings.get_int('expanded-width') === 500, 'Migration replaced the user’s Kara setting');
assert(settings.get_int('outer-radius') === 18, 'Migration missed an old radius');
assert(innerRadius(settings) === 24, 'The previous inner-radius alias did not migrate');
assert(activationMode(settings) === 'hover', 'The previous activation switches did not migrate');
assert(settings.get_strv('hidden-components').join() === 'network', 'Migration missed hidden components');
assert(settings.get_user_value('available-components') === null, 'Migration copied a stale component inventory');
assert(legacy.get_int('expanded-width') === 420, 'Migration rewrote the older settings');
settings.reset('outer-radius');
migrateLegacySettings(extension);
assert(settings.get_user_value('outer-radius') === null, 'Migration reapplied a setting after reset');

// An older Kara profile can use aliases while Edge Island already uses the new keys.
for (const key of settings.settings_schema.list_keys())
    settings.reset(key);
settings.set_string('activation-mode', 'hover');
settings.set_int('context-inner-radius', 13);
legacy.set_string('panel-opening-method', 'click');
legacy.set_int('inner-radius', 41);
migrateLegacySettings(extension);
assert(activationMode(settings) === 'hover', 'Edge Island overrode the opening method from older Kara');
assert(innerRadius(settings) === 13, 'Edge Island overrode the inner radius from older Kara');

const surfaces = new Lifecycle();
const calendar = {render: () => 'GNOME calendar'};
const banners = {render: () => 'GNOME banner'};
const osd = {render: () => 'GNOME OSD'};
for (const [key, actor] of [
    ['style-date-menu', calendar], ['style-notification-banners', banners], ['style-level-osd', osd],
]) {
    assert(settings.settings_schema.has_key(key), `Missing surface setting: ${key}`);
    assert(settings.get_boolean(key), `Existing Kara behavior must be the default for ${key}`);
    surfaces.bindFeature(settings, key, lifetime => lifetime.replace(actor, 'render', () => 'Kara'));
}
for (const [key, actor, stock] of [
    ['style-date-menu', calendar, 'GNOME calendar'],
    ['style-notification-banners', banners, 'GNOME banner'],
    ['style-level-osd', osd, 'GNOME OSD'],
]) {
    assert(actor.render() === 'Kara', 'Enabled surface did not receive Kara binding');
    settings.set_boolean(key, false);
    assert(actor.render() === stock, 'Turning off a surface did not restore GNOME');
    assert([calendar, banners, osd].every(other => other === actor || other.render() === 'Kara'),
        'Turning off a surface changed another surface');
    settings.set_boolean(key, true);
    assert(actor.render() === 'Kara', 'Re-enabling a surface did not apply Kara again');
}
assert(surfaces.clear().length === 0, 'Surface bindings failed to clean up');
settings.set_boolean('style-date-menu', false);
settings.set_boolean('style-date-menu', true);
assert(calendar.render() === 'GNOME calendar' && banners.render() === 'GNOME banner' &&
    osd.render() === 'GNOME OSD', 'A settings subscription outlived its owner');

// Feature initialization may synchronously change its own preference.
const reentrant = new Lifecycle();
let active = 0;
reentrant.bindFeature(settings, 'style-date-menu', lifetime => {
    settings.set_boolean('style-date-menu', false);
    active++;
    lifetime.add(() => active--);
});
assert(active === 0, 'Feature stayed attached after disabling itself during setup');
reentrant.clear();

print('Kara unit tests passed');
