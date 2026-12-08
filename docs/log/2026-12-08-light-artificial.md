# 2026-12-08: light-artificial (Antigravity, Gemini 4 Neon High)

Task: `light-artificial` (#35, `docs/tasks/light-artificial.md`, packages `@arcward/light` and `@arcward/render`).
Branch: `antigravity/light-artificial-1`.

## Plan

- Implement Scheme C artificial lighting (`axis-line` and `track-sun` with deterministic per-seed/time flicker, dead segments, and regional outages from `condition`) in `packages/light/src/artificial/**`, wiring cleanly into `packages/light/src/{light,shader/light-wgsl,shader/light-mirror,index}.ts` and `packages/light/workbench/`.
- Implement artificial light rendering (`packages/render/src/sky/artificial/**`) for drawing the glowing axis line (with dark dead segments and flicker) or moving track sun disc + glow and its light on the arch, wired into `packages/render/src/sky/{pass.ts,sky.wgsl,workbench.ts}`.
- Implement `tools/bench/gpu-checks/light-artificial.ts` and run real Apple Metal GPU checks (`pnpm bench --gpu-check light-artificial`) capturing full-resolution screenshots of axis-line and track-sun at day, dusk, and night on `small` and `tuned` presets, plus real GPU timing (< 1.5 ms sky pass budget).
