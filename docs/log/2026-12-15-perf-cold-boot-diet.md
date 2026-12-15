# 2026-12-15: Sever `reflections`/`craft` leaks from `default-passes` & isolate `render-boot` core chunk (#6633, Refs #5374)

- **Issue:** #6633 (`Refs #5374`)
- **Branch:** `antigravity/perf-cold-boot-diet` (from `origin/main@96eb60a4f`)
- **Role:** `[antigravity m4-mcp-key]`

## Goals

1. Break the accidental static edge `packages/render/src/water/shaders.ts` -> `../reflections/pass.ts` by importing `../reflections/reflection-sample.wgsl?raw` directly.
2. Break the accidental static edge `packages/render/src/terrain/pass.ts` -> `../craft/pass.ts` by importing `copyCraftTelemetry` / `defaultCraftTelemetry` / `MutableCraftTelemetry` directly from `../craft/telemetry.ts`.
3. In `apps/web/dev/rolldown-chunks.ts`, add `RENDER_CORE_SHARED_GROUP` (`render-core-shared`, `priority: 18`) for Stage-0 `render-boot` helpers and expand `RENDER_STAGE2_SHARED_GROUP` (`priority: 17`) so Stage-0 `render-boot` never pulls Stage-1 `render-shared` or Stage-2 `render-stage2-shared`, and Stage-1 `default-passes` never pulls Stage-2 `reflections`/`craft`/opt-in helpers.
4. Add non-regression assertions and tighten `renderClosureGz` ceiling in `apps/web/dev/worklet-dist.test.ts`.

## Measurements

To be populated after production build verification.
