# 2026-12-09 — Layered Orographic Mountain-Peak Lenticular Cap Clouds (`?flags=lenticular-caps`)

- **Tool / Model:** Antigravity (Gemini 4 Neon), worker `bank-lip`
- **Branch:** `antigravity/feat-render-lenticular-caps`
- **Scope:** Strictly inside `packages/render/src/lenticular-caps/**` + this log (`6` brand-new files; zero edits to `packages/core`, `clouds/`, `cloud-virga/`, `alpine-spindrift/`, `nacreous-clouds/`, `water-caustics/`, `sky-rainbow/`, or `pnpm-lock.yaml`).

## What was built
1. **`packages/render/src/lenticular-caps/placement.ts`**
   - Auto-discovered behind `export const flag = 'lenticular-caps'` at unused `LENTICULAR_CAPS_PASS_ORDER = PASS_ORDER.clouds + 7` (`317`, cleanly after `cloud-virga` `316` and before `micro-life` `320`).
   - Wrap-safe `640 m` peak-finder grid (`±10` cells = `±6,400 m`, seamless across `s = 0 / C` via `floorMod`/`wrapDeltaS`) with a 1-step summit-snap refinement so peaks anywhere inside a cell lock onto the true crest, warm-frame per-cell cache (`0` probes on hit), zero per-frame heap allocations, and injectable `LenticularHeightSampler` defaulting to `syntheticHeightAt`.
   - Selects prominent isolated summits & caldera rims (`h >= peakFloor` and `prominence > 12 m`, rejecting flat plateaus & oceans), stacks `2–3` progressively smaller leeward-shifted lenticular tiers hovering `72–220 m` above the crest (up to `24` peaks / `72` tiers), strictly excludes O'Neill Option B glass window strips (`isLenticularInOneillWindow` using normalized `isOneillWindowStrip(ring, sNorm)` + saucer footprint + `1.5%` strip margin), and clamps every tier strictly `<= 0.55 * R` on closed O'Neill cylinders.
   - Strict `0`-draw / `0`-writeBuffer fast-skips on `vacuum` (`density <= 0.02`), `wrecked`, `no-peaks`, `inactive`, and `zero-viewport`.
2. **`packages/render/src/lenticular-caps/lenticular-caps.wgsl` & `pass.ts`**
   - Automatic `shader-f16` (`enable f16;`, `lcf16` / `lcvec2..lcvec4`) with `f32` fallback via `buildLenticularCapsShaderWgsl`, exact `cylinderCamRelPos`, single instanced draw call (`draw(240, tierCount)` = 16-spoke 3-ring sculpted biconvex saucer shell), coalescing into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe `applySharedColorViewport(shared.encoder, w, h)` using `targets?.internalWidth`/`internalHeight` (`depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback).
   - Premultiplied alpha capped at WCAG-calm `<= 0.42`, silky sunlit pearl-white by day vs backlit apricot-crimson dawn/dusk alpenglow via algebraic Henyey-Greenstein forward Mie scatter (`g = 0.62`, zero `pow()`, zero derivatives, strictly ascending `smoothstep`), and exact `0`-byte `reducedMotion` freeze.
3. **`packages/render/src/lenticular-caps/{pass.test,pass.browser.test}.ts`**
   - Unit + real Apple Metal 3 WebGPU verification covering peak prominence detection, plateau/ocean rejection, warm-frame `0`-probe caching, O'Neill Option B exclusion & `0.55 * R` ceiling, daytime pearl-white vs backlit apricot alpenglow (`R > B * 1.25`), reversed-Z foreground occlusion (`0` RGB leak), exact `0`-byte `reducedMotion` freeze, HiFi-TAA internal viewport coalescing, and `isSoftwareWebGpuAdapter`-guarded 1080p budget.

## Verification & Real-GPU Measurements (Apple Metal 3)
- `biome check packages/render/src/lenticular-caps/`: **PASS (4 files, 0 issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (0 errors)**
- `node tools/check/src/cli.ts`: **PASS (15/15)**
- `@arcward/render` Node Vitest (`src/lenticular-caps/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (2/2 files, 5/5 tests)**
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/lenticular-caps/pass.browser.test.ts`): **PASS (1/1, `217 ms`, `0` GPU validation errors)**
  - `1080p high` warm `Renderer.frame()` CPU: **`0.070 ms`** (`f16 = true`, `peaks = 24`, `tiers = 72`, `cacheHit = true`, `sw = false`, `isSoftwareWebGpuAdapter`-guarded).
