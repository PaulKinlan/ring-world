# 2026-12-14 — `perf(render)` Coalesce `world-markings` and `world-screens` into `ctx.sharedColorPass` (`#6150`)

- **Branch:** `antigravity/perf-6150-coalesce-markings-screens`
- **Issue:** `#6150`
- **Draft PR:** pending

## Root Cause
- Both `packages/render/src/world-markings/pass.ts` (`order = 245`, `depthReadOnly: true`) and `packages/render/src/world-screens/pass.ts` (`order = 254`, read-only depth when prepass ran) execute inside the `[200, 270)` `ColorPassCoalescer` band but open standalone `ctx.encoder.beginRenderPass(...)` calls instead of reusing `ctx.sharedColorPass`, flushing the active `rgba16float` + `depth32float` TBDR pass.

## Planned Scope
- `packages/render/src/world-markings/**`
- `packages/render/src/world-screens/**`
- `docs/log/2026-12-14-perf-6150-coalesce-markings-screens.md`
