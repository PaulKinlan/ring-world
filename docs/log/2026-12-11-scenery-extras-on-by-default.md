# 2026-12-11: 52 scenery passes on by default (High quality only)

- Tool: Claude Code (Fable 5.2), project thread "Turn on ready feature flags by default".
- Decision `2026-12-11-scenery-extras-on` (Paul's card). Refs #4853.

## What changed

`SCENERY_DEFAULT_FLAGS` in `apps/web/src/skeleton/wire.ts`: 52 render-only passes (sky
optics, clouds, mist, surf, ice, volcanic and desert effects, cylinder light effects) are
part of the default worker flags. Left out on a low-quality start; `?flags=no-scenery`
switches all off, and they go with the M1.5 stack. The decision record lists what was
left out and why (Earth animals, settlements, duplicates, debug).

## Checked (cloud container, software WebGPU)

- All 88 off render-only passes were first started in groups of eight at `?q=high` on
  main: the groups that completed drew a first frame with no errors (some runs were lost
  to the machine's memory limit while other jobs ran).
- Default page on this branch with all 52 on, 640x360: first frame drawn, 0 page, console
  or telemetry errors (the render worker reports GPU validation errors through obs).
- Time to first frame, two runs each, `?q=high`: 9.15 s and 8.99 s with scenery, 9.02 s
  and 8.96 s with `?flags=no-scenery`. No measurable start-up cost; passes load lazily.
- No new panels or controls (render passes only).

## Not checked: needs a real GPU

Frame time. Software rendering here says nothing about it. Compare the default page
with `?flags=no-scenery` using `?flags=perf-profiler` (Alt+Shift+O), at dawn or dusk over
water where the most passes are in view. Also needs a look by eye for doubled effects.
