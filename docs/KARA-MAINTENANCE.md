# Kara — maintenance and performance

Target: GNOME Shell 51 (local system: 51.2). Kara runs in the Shell
process; correctness and frame pacing take priority over adding features.

## Performance pass — 0.1.58

- Scope controller settings invalidation to the settings it actually reads;
  dock-only preferences no longer reset a pending Quick Settings hover.
- Avoid querying indicator preferred width when the allocated trigger width
  and cached fallback dimensions suffice.
- Create fullscreen window preview shader effects only when needed and avoid
  resynchronizing all previews on unrelated controller refreshes.
- Avoid unchanged display-corner position, size and clipping operations.
- Do not query pointer coordinates for disabled top-bar hover.
- Add a smoke regression assertion for independent dock settings.

These are code-level reductions in work, not measured FPS improvements.
No appearance, spring constants or native component actions were deliberately
changed. Shader/Cairo cost and remaining relayout activity require profiling.

## Measure before further optimization

Use the same GNOME session, resolution, scaling, refresh rate, windows and
other enabled extensions for both measurements. Compare Kara off/on and then
old/new Kara. Repeat each scenario three times:

| Scenario | Capture |
| --- | --- |
| Idle desktop, pointer still (30 seconds) | Shell CPU, memory, background timers |
| Move pointer across desktop and top bar | Shell CPU, missed frames |
| Repeated Quick Settings open/close and submenu changes | Frame times, relayout, Cairo and shader cost |
| Overview entry/exit, app grid, workspace switch | Frame times, shader/offscreen render cost |
| Dock reveal/hide and focus changes | Layout and pointer callback cost |
| Fullscreen enter/exit and secondary monitor | Correct masks, frame times |
| Notification burst and volume/brightness changes | Animation frame time |
| Enable/disable 20 times | Signals, timers, actors, memory trend |

Use Sysprof on the actual desktop when available, including GNOME Shell /
Mutter traces. Compare frame time distributions, not only average FPS.
Frame budgets: 60 Hz = 16.67 ms, 120 Hz = 8.33 ms, 144 Hz = 6.94 ms.
Kara must consume only part of the total compositor frame budget.

For logs on the desktop:
```sh
journalctl --user -b -f -o cat
```

Record scenario, exact steps, refresh rate, scaling, GPU, release,
enabled extensions, log errors and before/after measurements in each issue.

## Priorities for further work

1. Profile overview fullscreen preview shaders and workspace masks:
   offscreen rendering may dominate CPU-side JS improvements.
2. Profile pointer-driven dock and top-bar updates. Coalesce motion only
   when measurements justify it, preserving immediate clicks and menu grabs.
3. Profile Cairo surface redraws and allocation-triggered controller refreshes.
   Split invalidation by geometry, style, catalog and settings if still hot.
4. Review actor/signal ownership and cancellation on disable and session lock.
5. Keep private GNOME APIs inside integration modules; verify against every
   supported Shell major version before adding it to metadata.

Do not reduce animation quality or remove features just to hide a performance
problem. Retain native GNOME actions, keyboard navigation and reduced motion.

## Release gate

- One focused patch per problem, no unrelated visual changes.
- Preserve existing modifications and keep baseline reproducible in Git.
- Reproduce issue and add regression test where feasible.
- Run `make test`, `make build`, `make test-shell`, then `make package`.
- Run graphical scenarios on real GNOME, including multi-monitor and reduced motion.
- Advance metadata patch and integer version once per completed change set.
- Run `make install`, verify installed metadata, start a fresh GNOME session
  to load updated JavaScript and repeat the problematic scenario.
- Report any failed release gate; do not claim a runtime fix until verified.

Keep architecture and design rules in KARA-DESIGN.md and motion constants
in src/animation/spring.js. Keep feature-specific shell integration in
src/integration, reusable drawing in src/ui, pure geometry in src/geometry,
and cleanup ownership in src/core/lifecycle.js.
