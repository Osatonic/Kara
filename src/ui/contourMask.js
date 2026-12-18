// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

export const ContourMask = GObject.registerClass(
class KaraContourMask extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, `
            uniform vec4 frame;
            uniform vec4 shape;
            uniform float side;
        `, `
            // Clutter adds two pixels before the allocation and one after.
            vec2 p = cogl_tex_coord_in[0].xy * (frame.xy + 3.0) - 2.0;
            p -= vec2(frame.x - shape.x, frame.z);
            if (p.y >= 0.0) {
                float bottom = shape.y;
                float radius = shape.z;
                float shoulder = shape.w;
                float d = min(p.x, bottom - p.y);
                if (p.x < radius && p.y > bottom - radius) {
                    vec2 center = vec2(radius, bottom - radius);
                    d = min(d, radius - length(p - center));
                }
                if (p.x < 0.0 && p.y < shoulder) {
                    vec2 center = vec2(-shoulder, shoulder);
                    float wing = min(length(p - center) - shoulder, p.x + shoulder);
                    d = max(d, wing);
                }
                if (p.y > bottom && p.x > shape.x - side) {
                    vec2 center = vec2(shape.x - side, bottom + side);
                    float wing = min(length(p - center) - side, center.y - p.y);
                    d = max(d, wing);
                }
                cogl_color_out *= smoothstep(-0.5, 0.5, d);
            }
        `);
    }

    update(width, height, header, contour) {
        const frame = [width, height, header, 0];
        const shape = [contour.width, contour.height, contour.inner, contour.top];
        const key = [...frame, ...shape, contour.side].join(',');
        if (this.key === key)
            return;
        this.key = key;
        this.set_uniform_float('frame', 4, frame);
        this.set_uniform_float('shape', 4, shape);
        this.set_uniform_float('side', 1, [contour.side]);
        this.queue_repaint();
    }
});

export const PopupContourMask = GObject.registerClass(
class KaraPopupContourMask extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, `
            uniform vec4 bounds;
            uniform vec2 surfaceSize;
            uniform float radius;
            uniform float shoulder;
            uniform vec3 orientation;
        `, `
            vec2 p = cogl_tex_coord_in[0].xy * (surfaceSize + 3.0) - 2.0;
            if (orientation.y > 0.0)
                p = p.yx;
            if (orientation.x > 0.0)
                p.y = (orientation.y > 0.0 ? surfaceSize.x : surfaceSize.y) - p.y;
            float x = min(p.x - bounds.x, bounds.y - p.x);
            float y = bounds.z - p.y;
            float d = min(min(x, y), p.y);
            float roundEdge = bounds.w > 0.0 ? p.x - bounds.x : x;
            if (orientation.z > 0.0)
                y = min(y, p.y);
            if (roundEdge < radius && y < radius)
                d = min(d, radius - length(vec2(roundEdge, y) - vec2(radius)));
            if (shoulder > 0.0 && p.y < shoulder) {
                float concave = length(vec2(x + shoulder, p.y - shoulder)) - shoulder;
                float wing = min(min(concave, x + shoulder), p.y);
                d = max(d, wing);
            }
            cogl_color_out *= smoothstep(-0.5, 0.5, d);
        `);
    }

    update(width, height, left, right, depth, radius, docked, reverse = false, sideways = false, rounded = false, shoulder = 0) {
        const values = [width, height, left, right, depth, docked, reverse, sideways, rounded, shoulder, radius];
        const key = values.join(',');
        if (key === this.key)
            return;
        this.key = key;
        this.set_uniform_float('surfaceSize', 2, [width, height]);
        this.set_uniform_float('bounds', 4, [left, right, depth, docked ? 1 : 0]);
        this.set_uniform_float('radius', 1, [radius]);
        this.set_uniform_float('shoulder', 1, [shoulder]);
        this.set_uniform_float('orientation', 3, [Number(reverse), Number(sideways), Number(rounded)]);
        this.queue_repaint();
    }
});
