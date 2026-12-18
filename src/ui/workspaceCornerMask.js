// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

export const WorkspaceCornerMask = GObject.registerClass(
class KaraWorkspaceCornerMask extends Clutter.ShaderEffect {
    vfunc_get_static_snippet() {
        return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, `
            uniform vec4 workspace;
            uniform vec4 frame;
        `, `
            // Match the other Kara masks' Clutter offscreen padding.
            vec2 p = cogl_tex_coord_in[0].xy * (workspace.xy + 3.0) - 2.0;
            p -= frame.xy;
            float radius = p.y < frame.w * 0.5 ? workspace.z : workspace.w;
            vec2 edge = min(p, frame.zw - p);
            if (radius > 0.0 && edge.x < radius && edge.y < radius) {
                float d = radius - length(vec2(radius) - edge);
                cogl_color_out *= smoothstep(-0.5, 0.5, d);
            }
        `);
    }

    update(width, height, top, bottom, frame = [0, 0, width, height]) {
        const values = [width, height, top, bottom];
        const key = [...values, ...frame].join(',');
        if (this.key === key)
            return;
        this.key = key;
        this.set_uniform_float('workspace', 4, values);
        this.set_uniform_float('frame', 4, frame);
        this.queue_repaint();
    }
});
