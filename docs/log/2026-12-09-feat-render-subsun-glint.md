# 2026-12-09 — High-Altitude Aviator's Subsun Specular Ice-Plate Mirror Reflection (`?flags=subsun-glint`)

- **Tool & model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-subsun-glint`
- **Pass order:** `PASS_ORDER.clouds + 67` (`377`, strictly after `canyon-swifts` `376` and well before `PASS_ORDER.resolve` `800`)
- **Files added (`6` brand-new files; zero edits to `packages/core`, `sun-pillars/`, `sun-glitter/`, `halo-sundogs/`, or `pnpm-lock.yaml`):**
  - `packages/render/src/subsun-glint/model.ts`
  - `packages/render/src/subsun-glint/subsun-glint.wgsl`
  - `packages/render/src/subsun-glint/pass.ts`
  - `packages/render/src/subsun-glint/pass.test.ts`
  - `packages/render/src/subsun-glint/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-subsun-glint.md`

## What Was Built

1. **Physical High-Altitude Subsun Optics Model (`model.ts`):**
   - Auto-discovered behind `?flags=subsun-glint` at unused `SUBSUN_GLINT_PASS_ORDER = PASS_ORDER.clouds + 67` (`377`).
   - Activates aloft (`camH >= 350 m`) during sunlit daylight (`sunElevRad ∈ [0.05, 1.15]`, `sunVisible > 0.05`) on atmospheric open rings (`density > 0.02`), computing the exact mirrored subsun direction `(sunDir.x, sunDir.y, -sunDir.z)` at `-sunElevRad` along the solar azimuth, an orthonormal optical frame `(subSunDir, azRight, colUp)`, exact left-handed Arcward camera basis matching `frame/camera.ts`, and tight projected screen-space NDC quad bounds (`~16°`) covering the vertical mirror column and horizontal subparhelic side-glint wings.
   - Strict `0`-draw / `0`-`writeBuffer` skips on `disabled`, `zero-viewport`, closed O'Neill `cylinder` (`ends === 'caps'`), `wrecked`, `vacuum` (`<= 0.02`), `low-altitude` (`< 350 m`), `night` (`sunElevRad <= 0.05` or `sunVisible <= 0.05`), `high-sun` (`> 1.15`), and `away-from-subsun`.
   - WCAG-calm additive HDR cap (`<= 0.36`), exact `0`-byte `reducedMotion` freeze (`animTimeS === 0`), zero per-frame allocations.

2. **Tight-Quad Depth-Safe Shader & Coalesced Pass (`subsun-glint.wgsl`, `pass.ts`):**
   - Single tight projected quad draw (`draw(6)`), automatic `shader-f16` (`sgf16`/`sgvec3`) + `f32` fallback, fast downward-hemisphere (`rd.z >= 0.02`) & outer-column angular early-out (`cosAng < 0.9583`) **BEFORE** `textureLoad(depthTex)`.
   - Reversed-Z depth-safe foreground occlusion: close foreground geometry (`< 180 m`) produces exact `0` bleed, transitioning smoothly across `180..480 m` over distant terrain/cloud decks and emitting full column glow against open downward sky (`sceneDepth <= 1e-6`).
   - Pure algebraic pearly-gold specular subsun core, elongated vertical subsun mirror column, subtle horizontal subparhelic side-glint wings, and gentle crystal-facet shimmer (zero `pow()`, zero `atan2`/`asin`, zero derivatives, all `smoothstep(lo < hi)`).
   - Coalesces cleanly into BOTH `depthless` AND `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA dynres-safe `applySharedColorViewport`, standalone color-only fallback on writable depth, stale `#initToken` cancellation, and idempotent `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `biome check packages/render/src/subsun-glint/`: **PASS (`4` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/subsun-glint/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `7/7` tests)**
  - CPU `packSubsunGlintUniformsInto`: **`0.01067 ms/frame`** (zero per-frame heap allocations)
- `@arcward/render` Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/subsun-glint/pass.browser.test.ts`): **PASS (`1/1` file, `2/2` tests, `245 ms`, `0` GPU validation errors)**
  - Verified pearly-gold subsun mirror column & side wings (`R > B`), `lastCoalesced === true`, exact `0`-px `reducedMotion` freeze (`+35 s`), `0`-draw/`0`-px skips (`low-altitude`, `night`, `vacuum`, `cylinder`), exact `0`-px close-foreground occlusion (`depth = 0.5`), and **`1080p high` warm frame encode: `normalised = 0.115 ms` (`f16=true`, `software=false`, `isSoftwareWebGpuAdapter`-guarded)**.
