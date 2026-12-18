// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import System from 'system';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {sleep} from 'resource:///org/gnome/shell/ui/scripting.js';

const UUID = 'kara@local';
const MODE = GLib.getenv('KARA_PERF_MODE');
const CLOCK = Number(GLib.getenv('KARA_PERF_CLK_TCK'));
const RUNS = Number(GLib.getenv('KARA_PERF_RUNS') ?? 5);
const FRAME = 1000 / 60;
const FOCUS = GLib.getenv('KARA_PERF_FOCUS')?.split(',');
const DIRECT = !!GLib.getenv('KARA_PERF_PROGRAMMATIC');
const now = () => GLib.get_monotonic_time() / 1000;

async function until(predicate, description) {
    for (let i = 0; i < 250; i++) {
        const value = predicate();
        if (value)
            return value;
        await sleep(12);
    }
    throw new Error(description);
}

function read(path) {
    return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
}

function ticks(line) {
    const fields = line.slice(line.lastIndexOf(')') + 2).split(' ');
    return Number(fields[11]) + Number(fields[12]);
}

function gpuCounters() {
    const directory = Gio.File.new_for_path('/proc/self/fdinfo');
    const files = directory.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    const clients = new Set();
    const engines = {};
    let file;
    while ((file = files.next_file(null))) {
        let data;
        try {
            data = read('/proc/self/fdinfo/' + file.get_name());
        } catch {
            continue;
        }
        const id = data.match(/^drm-client-id:\s+(\d+)/m)?.[1];
        const driver = data.match(/^drm-driver:\s+(\S+)/m)?.[1];
        const device = data.match(/^drm-pdev:\s+(\S+)/m)?.[1];
        const key = [driver, device, id].join('/');
        if (id === undefined || clients.has(key))
            continue;
        clients.add(key);
        for (const match of data.matchAll(/^drm-engine-([\w-]+):\s+(\d+) ns/gm)) {
            const engine = [driver, device, match[1]].join('/');
            engines[engine] = (engines[engine] ?? 0) + Number(match[2]) / 1e6;
        }
    }
    files.close(null);
    return engines;
}

function snapshot() {
    const proc = read('/proc/self/stat');
    const pid = proc.split(' ')[0];
    const memory = read('/proc/self/smaps_rollup');
    const kib = name => Number(memory.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm'))?.[1]);
    return {cpu: ticks(proc), main: ticks(read(`/proc/self/task/${pid}/stat`)),
        rss: kib('Rss'), pss: kib('Pss'), gpu: gpuCounters(), time: now()};
}

function profileMethods(extension) {
    const counters = {};
    const patch = (object, method, label = method) => {
        if (typeof object?.[method] !== 'function')
            return;
        const original = object[method];
        let lastArgs;
        object[method] = function (...args) {
            const started = now();
            try {
                return original.apply(this, args);
            } finally {
                const item = counters[label] ??= {calls: 0, duplicateArgs: 0, ms: 0, max: 0};
                if (args.length && lastArgs?.length === args.length &&
                    args.every((value, i) => value === lastArgs[i]))
                    item.duplicateArgs++;
                lastArgs = args;
                const duration = now() - started;
                item.calls++;
                item.ms += duration;
                item.max = Math.max(duration, item.max);
            }
        };
    };
    const controller = extension?._controller;
    for (const method of ['_refresh', '_measure', '_paint', '_updateHover', '_tick'])
        patch(controller, method);
    for (const method of ['syncMenuItems', 'syncOutsideClick', 'syncPanelMenuGeometry'])
        patch(controller?.shell, method);
    for (const [label, object, methods] of [
        ['QuickRoot', controller?.shell.root, ['set_size', 'set_clip']],
        ['QuickScroll', controller?.shell.pointer, ['set_position', 'set_clip']],
        ['QuickBackground', controller?.background.actor, ['set_position', 'set_size', 'queue_repaint']],
        ['Stage', global.stage, ['get_actor_at_pos']],
    ]) {
        for (const method of methods)
            patch(object, method, `${label}.${method}`);
    }
    patch(Main.overview.dash, 'setMaxSize', 'Dash.setMaxSize');
    const host = Main.overview.dash.get_parent()?.get_parent();
    const drawer = host?.get_children().find(actor => actor.name === 'kara-dock-app-panel');
    patch(drawer, 'queue_redraw', 'Drawer.queue_redraw');
    patch(drawer?.get_last_child(), 'queue_repaint', 'DrawerGradient.queue_repaint');
    patch(Main.overview.dash, 'get_preferred_width', 'Dash.get_preferred_width');
    patch(Main.overview.dash, 'get_preferred_height', 'Dash.get_preferred_height');
    return counters;
}

export async function run() {
    await until(() => !Main.layoutManager._startingUp, 'GNOME did not finish starting');
    const source = Main.panel.statusArea.quickSettings;
    await until(() => source.mapped && source._system, 'Quick Settings did not load');
    Main.overview.hide();
    await until(() => !Main.overview.visible && !Main.overview.animationInProgress, 'Overview never became idle');
    const manager = Main.extensionManager;
    const entry = manager.lookup(UUID);
    if (MODE === 'kara') {
        if (!entry || !manager.enableExtension(UUID))
            throw new Error('Kara could not be enabled');
        await until(() => entry.stateObj?._controller?.state.value === 'collapsed', 'Kara did not settle');
    }
    const counters = GLib.getenv('KARA_PERF_METHODS') ? profileMethods(entry?.stateObj) : null;
    const pointer = global.stage.get_context().get_backend().get_default_seat()
        .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const move = (x, y) => pointer.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    const press = button => pointer.notify_button(GLib.get_monotonic_time(), 1, button);
    const clickAt = async (x, y) => {
        move(x, y);
        await sleep(70);
        press(Clutter.ButtonState.PRESSED);
        press(Clutter.ButtonState.RELEASED);
    };
    const click = actor => {
        const [x, y] = actor.get_transformed_position();
        const [w, h] = actor.get_transformed_size();
        return clickAt(x + w / 2, y + h / 2);
    };
    let segment = null;
    let lastLoop = now();
    const beforeId = global.stage.connect('before-paint', () => {
        if (segment)
            segment.before = now();
    });
    const afterId = global.stage.connect('after-paint', () => {
        if (!segment)
            return;
        const t = now();
        segment.paints.push(t);
        if (segment.before !== undefined)
            segment.paintMs.push(t - segment.before);
    });
    const eventId = global.stage.connect('captured-event', (_, event) => {
        if (segment && event.type() === Clutter.EventType.BUTTON_PRESS)
            segment.input = now();
        return Clutter.EVENT_PROPAGATE;
    });
    const loopId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
        const t = now();
        if (segment)
            segment.loop.push(Math.max(0, t - lastLoop - 8));
        lastLoop = t;
        return GLib.SOURCE_CONTINUE;
    });

    async function batch(name, test, cleanup = null, count = RUNS) {
        if (FOCUS && !FOCUS.includes(name))
            return;
        const before = snapshot();
        const rows = [];
        for (let i = 0; i < count; i++) {
            await sleep(180);
            segment = {start: now(), paints: [], paintMs: [], loop: []};
            const data = await test();
            const row = segment;
            segment = null;
            const paints = row.input === undefined ? row.paints : row.paints.filter(t => t >= row.input);
            const gaps = paints.slice(1).map((t, j) => t - paints[j]);
            rows.push({paintMs: row.paintMs, gaps, loop: row.loop,
                late: gaps.filter(gap => gap >= FRAME * 1.5).length,
                inputPaint: row.input === undefined ? null :
                    row.paints.find(t => t >= row.input) - row.input,
                ...data});
            await cleanup?.();
        }
        const after = snapshot();
        const report = {name, mode: MODE, rows, start: before.time, end: after.time, wallMs: after.time - before.time,
            cpuMs: (after.cpu - before.cpu) * 1000 / CLOCK, mainMs: (after.main - before.main) * 1000 / CLOCK,
            memory: {rss: [before.rss, after.rss], pss: [before.pss, after.pss]},
            gpu: Object.fromEntries(Object.entries(after.gpu)
                .filter(([key]) => key in before.gpu).map(([key, value]) => [key, value - before.gpu[key]])),
            methods: counters};
        print('KARA_PERF ' + JSON.stringify(report));
        if (counters) {
            for (const key of Object.keys(counters))
                delete counters[key];
        }
    }

    try {
        await sleep(500);
        const date = Main.panel.statusArea.dateMenu;
        await batch('idle', async () => {
            await sleep(2000);
            return {};
        }, null, 2);
        await batch('topbar-pointer', async () => {
            const monitor = Main.layoutManager.primaryMonitor;
            const y = monitor.y + 12;
            for (let i = 0; i < 48; i++) {
                move(monitor.x + 10 + (monitor.width - 20) * (i % 24) / 24, y);
                await sleep(12);
            }
            move(monitor.x + monitor.width / 2, monitor.y + 100);
            return {};
        }, null, Math.min(3, RUNS));
        for (const [name, button, menu] of [['quick', source, source.menu], ['topbar', date, date.menu]]) {
            await batch(name, async () => {
                if (DIRECT) {
                    menu.open();
                } else if (name === 'quick') {
                    const {x, y, width} = Main.layoutManager.primaryMonitor;
                    await clickAt(x + width - 14, y + 9);
                } else {
                    await click(button);
                }
                await until(() => menu.isOpen, `${name} did not open`);
                const response = now() - (segment.input ?? segment.start);
                await sleep(600);
                return {response};
            }, () => menu.close());
        }

        const closeOverview = async () => {
            Main.overview.hide();
            await until(() => !Main.overview.visible && !Main.overview.animationInProgress, 'Overview did not close');
        };
        await batch('overview', async () => {
            await click(Main.panel.statusArea.activities);
            await until(() => Main.overview.visible, 'Overview did not open');
            const response = now() - (segment.input ?? segment.start);
            await until(() => !Main.overview.animationInProgress, 'Overview did not settle');
            return {response, settled: now() - (segment.input ?? segment.start)};
        }, closeOverview);

        await batch('applications', async () => {
            const started = now();
            Main.overview.showApps();
            await until(() => Main.overview.visible, 'Applications did not open');
            const response = now() - started;
            await sleep(850);
            return {response};
        }, closeOverview);

        for (const id of ['org.gnome.Calculator.desktop', 'org.gnome.Settings.desktop']) {
            const app = Shell.AppSystem.get_default().lookup_app(id);
            if (!app) {
                print(`KARA_PERF_SKIP missing ${id}`);
                continue;
            }
            await batch(id, async () => {
                const started = now();
                app.activate();
                await until(() => app.get_windows().some(window =>
                    window.get_compositor_private()?.mapped), `${id} did not map a window`);
                return {response: now() - started};
            }, async () => {
                for (const window of app.get_windows())
                    window.delete(global.get_current_time());
                await until(() => !app.get_windows().length, `${id} did not close`);
            }, Math.min(RUNS, 4));
        }

        if (MODE === 'kara') {
            await batch('drawer-scroll', async () => {
                Main.overview.show();
                await until(() => Main.overview.visible && !Main.overview.animationInProgress,
                    'Overview did not settle before opening the drawer');
                Main.overview.showApps();
                const viewport = await until(() => {
                    const host = Main.overview.dash.get_parent()?.get_parent();
                    const drawer = host?.get_children().find(actor => actor.name === 'kara-dock-app-panel');
                    const view = drawer?.get_first_child();
                    return view?.mapped && view.opacity === 255 ? view : null;
                }, 'Kara drawer did not open');
                const [x, y] = viewport.get_transformed_position();
                move(x + viewport.width / 2, y + viewport.height / 2);
                for (let i = 0; i < 42; i++) {
                    pointer.notify_scroll_continuous(GLib.get_monotonic_time(), 0, i < 21 ? 0.6 : -0.6,
                        Clutter.ScrollSource.FINGER, Clutter.ScrollFinishFlags.NONE);
                    await sleep(12);
                }
                await sleep(260);
                return {scrollEnd: viewport.vadjustment.value};
            }, closeOverview, Math.min(3, RUNS));
        }

        if (MODE === 'kara' && GLib.getenv('KARA_PERF_STRESS')) {
            let cycle = 0;
            const karaLayers = actor => Number(actor.name?.startsWith('kara-') ?? false) +
                actor.get_children().reduce((count, child) => count + karaLayers(child), 0);
            await batch('stress', async () => {
                source.menu.open();
                await sleep(95);
                source.menu.close();
                await sleep(90);
                manager.disableExtension(UUID);
                await until(() => !entry.stateObj?._controller, 'Kara did not unload');
                cycle++;
                const layers = karaLayers(global.stage);
                if (layers)
                    throw new Error(`Cycle ${cycle} left ${layers} Kara actors on stage`);
                const pss = cycle % 10 === 0
                    ? Number(read('/proc/self/smaps_rollup').match(/^Pss:\s+(\d+)/m)?.[1]) : null;
                manager.enableExtension(UUID);
                await until(() => entry.stateObj?._controller?.state.value === 'collapsed', 'Kara did not re-enable');
                return {cycle, layers, disabledPss: pss};
            }, null, Number(GLib.getenv('KARA_PERF_STRESS')));
            if (GLib.getenv('KARA_PERF_GC_CHECK')) {
                manager.disableExtension(UUID);
                await until(() => !entry.stateObj?._controller, 'Kara did not unload before the memory check');
                await sleep(2000);
                const pssKiB = () => Number(read('/proc/self/smaps_rollup').match(/^Pss:\s+(\d+)/m)?.[1]);
                const before = pssKiB();
                const started = now();
                System.gc();
                const pause = now() - started;
                await sleep(2000);
                print('KARA_PERF_GC ' + JSON.stringify({mode: MODE, before, after: pssKiB(), pause}));
            }
        }
    } finally {
        segment = null;
        global.stage.disconnect(beforeId);
        global.stage.disconnect(afterId);
        global.stage.disconnect(eventId);
        GLib.Source.remove(loopId);
    }
    print('KARA PERFORMANCE PASSED');
}
