// SPDX-License-Identifier: GPL-3.0-or-later
// Pixel sampling and magnifier adapted from Color Picker by tuberry.
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {clamp} from '../animation/spring.js';

const COLUMNS = 11;
const ROWS = 9;
const CENTER_COLUMN = (COLUMNS - 1) / 2;
const CENTER_ROW = (ROWS - 1) / 2;
const BORDER = 3;
const CELL_SIZE = 12;
const SIZE = COLUMNS * CELL_SIZE + 2 * BORDER;
const GRID_HEIGHT = ROWS * CELL_SIZE;
const FOOTER_Y = BORDER + GRID_HEIGHT;
const GRID_CENTER_Y = BORDER + GRID_HEIGHT / 2;

function colorCode(sample) {
    return '#' + Array.from(sample(0, 0), value => value.toString(16).padStart(2, '0')).join('');
}

function roundedRect(cr, width, height, radius) {
    if (!radius) {
        cr.rectangle(0, 0, width, height);
        return;
    }
    const quarter = Math.PI / 2;
    cr.arc(width - radius, radius, radius, -quarter, 0);
    cr.arc(width - radius, height - radius, radius, 0, quarter);
    cr.arc(radius, height - radius, radius, quarter, Math.PI);
    cr.arc(radius, radius, radius, Math.PI, 3 * quarter);
    cr.closePath();
}

export class ColorPicker {
    constructor(settings) {
        this.settings = settings;
        this.actor = new St.Widget({
            name: 'kara-color-picker',
            layout_manager: new Clutter.FixedLayout(),
            reactive: true,
            can_focus: true,
            visible: false,
            cursor_type: Clutter.CursorType.NONE,
        });
        this.actor.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        this.panel = new St.Widget({width: SIZE, height: SIZE,
            layout_manager: new Clutter.FixedLayout(), reactive: false, visible: false});
        this.loupe = new St.DrawingArea({width: SIZE, height: SIZE, reactive: false});
        this.loupe.connect('repaint', () => this._draw());
        this.panel.add_child(this.loupe);
        this.footer = new St.Widget({width: SIZE, height: SIZE - FOOTER_Y, y: FOOTER_Y,
            layout_manager: new Clutter.BinLayout(), reactive: false});
        this.code = new St.Label({style_class: 'kara-picker-code', reactive: false,
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.footer.add_child(this.code);
        this.panel.add_child(this.footer);
        this.actor.add_child(this.panel);
        this.radiusId = settings.connect('changed::outer-radius', () => this.loupe.queue_repaint());
        this.actor.connect('motion-event', (_actor, event) => {
            this._move(event.get_coords());
            return Clutter.EVENT_STOP;
        });
        this.actor.connect('button-release-event', (_actor, event) => {
            if (event.get_button() === Clutter.BUTTON_PRIMARY)
                void this._pick(event.get_coords());
            return Clutter.EVENT_STOP;
        });
        this.actor.connect('key-press-event', (_actor, event) => {
            if (event.get_key_symbol() === Clutter.KEY_Escape)
                this.cancel();
            return Clutter.EVENT_STOP;
        });
        Main.layoutManager.addTopChrome(this.actor);
    }

    async start() {
        if (this.session || this.destroyed)
            return;
        const session = this.session = {};
        try {
            const [content, scale] = await new Shell.Screenshot().screenshot_stage_to_content();
            if (this.session !== session)
                return;
            session.texture = content.get_texture();
            session.scale = scale;
            this.actor.get_parent()?.set_child_above_sibling(this.actor, null);
            this.actor.show();
            session.grab = Main.pushModal(this.actor, {actionMode: Shell.ActionMode.POPUP});
            if (!session.grab || global.stage.get_grab_actor() !== this.actor) {
                this.cancel();
                return;
            }
            this._move(global.get_pointer());
        } catch (error) {
            if (this.session === session)
                this.cancel();
            console.error('[Kara] Could not start the color picker', error);
        }
    }

    _move([x, y]) {
        const session = this.session;
        if (!session?.grab || session.picking)
            return;
        if (session.pointer?.[0] === x && session.pointer[1] === y)
            return;
        this.panel.set_position(Math.round(x - SIZE / 2), Math.round(y - GRID_CENTER_Y));
        // Keep only the newest pointer position while a texture read is in flight.
        session.pending = session.pointer = [x, y];
        if (!session.sampling)
            void this._preview(session);
    }

    async _preview(session) {
        session.sampling = true;
        try {
            while (this.session === session && session.pending && !session.picking) {
                const coords = session.pending;
                session.pending = null;
                const sample = await this._sample(session, coords, CENTER_COLUMN, CENTER_ROW);
                if (this.session === session && !session.picking) {
                    session.previewCoords = coords;
                    this.preview = sample;
                    const code = colorCode(sample);
                    if (this.code.text !== code)
                        this.code.text = code;
                    this.loupe.queue_repaint();
                    this.panel.show();
                }
            }
        } catch (error) {
            if (this.session === session) {
                this.cancel();
                console.error('[Kara] Could not preview the selected pixel', error);
            }
        } finally {
            session.sampling = false;
        }
    }

    async _sample({texture, scale}, [stageX, stageY], halfWidth = 0, halfHeight = 0) {
        const width = texture.get_width();
        const height = texture.get_height();
        const x = clamp(Math.floor(stageX * scale), 0, width - 1);
        const y = clamp(Math.floor(stageY * scale), 0, height - 1);
        const left = Math.max(0, x - halfWidth);
        const top = Math.max(0, y - halfHeight);
        const w = Math.min(width, x + halfWidth + 1) - left;
        const h = Math.min(height, y + halfHeight + 1) - top;
        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            const pixbuf = await Shell.Screenshot.composite_to_stream(
                texture, left, top, w, h, scale, null, 0, 0, 1, stream);
            // Rows may contain padding. Clamp offsets at the screen edges so the
            // center cell always samples the pixel directly under the pointer.
            const pixels = pixbuf.get_pixels();
            const stride = pixbuf.get_rowstride();
            const channels = pixbuf.get_n_channels();
            return (dx, dy) => {
                const offset = clamp(y - top + dy, 0, h - 1) * stride +
                    clamp(x - left + dx, 0, w - 1) * channels;
                return pixels.subarray(offset, offset + 3);
            };
        } finally {
            stream.close(null);
        }
    }

    _draw() {
        const cr = this.loupe.get_context();
        const [size, height] = this.loupe.get_surface_size();
        const unit = size / SIZE;
        const cell = CELL_SIZE * unit;
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.paint();
        cr.setOperator(Cairo.Operator.OVER);
        const radius = Math.min(this.settings.get_int('outer-radius') * unit, size / 2);
        const border = BORDER * unit;
        roundedRect(cr, size, height, radius);
        cr.setSourceRGB(0, 0, 0);
        cr.fill();
        if (this.preview) {
            cr.translate(border, border);
            roundedRect(cr, size - 2 * border, height - 2 * border, Math.max(0, radius - border));
            cr.clip();
            cr.save();
            cr.setAntialias(Cairo.Antialias.NONE);
            for (let y = 0; y < ROWS; y++) {
                for (let x = 0; x < COLUMNS; x++) {
                    // Leave a single black pixel between cells. At the edges the frame supplies the line.
                    const left = x * cell + (x ? unit / 2 : 0);
                    const top = y * cell + (y ? unit / 2 : 0);
                    const right = (x + 1) * cell - (x < COLUMNS - 1 ? unit / 2 : 0);
                    const bottom = (y + 1) * cell - (y < ROWS - 1 ? unit / 2 : 0);
                    const [r, g, b] = this.preview(x - CENTER_COLUMN, y - CENTER_ROW);
                    cr.setSourceRGB(r / 255, g / 255, b / 255);
                    cr.rectangle(left, top, right - left, bottom - top);
                    cr.fill();
                }
            }
            cr.restore();
            cr.setSourceRGB(1, 1, 1);
            const outline = 2 * unit;
            const inset = outline / 2;
            cr.setLineWidth(outline);
            cr.rectangle(CENTER_COLUMN * cell + inset, CENTER_ROW * cell + inset,
                cell - outline, cell - outline);
            cr.stroke();
        }
        cr.$dispose();
    }

    async _pick(coords) {
        const session = this.session;
        if (!session?.grab || session.picking)
            return;
        session.picking = true;
        try {
            const [x, y] = coords;
            const cached = session.previewCoords?.[0] === x && session.previewCoords[1] === y;
            const sample = cached ? this.preview : await this._sample(session, coords);
            if (this.session !== session)
                return;
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, colorCode(sample));
        } catch (error) {
            console.error('[Kara] Could not read the selected pixel', error);
        } finally {
            if (this.session === session)
                this.cancel();
        }
    }

    cancel() {
        const session = this.session;
        this.session = null;
        if (!session)
            return;
        if (session.grab)
            Main.popModal(session.grab);
        this.actor.hide();
        this.panel.hide();
        this.preview = null;
        this.code.text = '';
        this.loupe.queue_repaint();
    }

    destroy() {
        this.destroyed = true;
        this.settings.disconnect(this.radiusId);
        this.cancel();
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
    }
}
