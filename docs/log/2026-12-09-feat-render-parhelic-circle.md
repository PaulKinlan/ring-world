# 2026-12-09 — 360° Horizontal Ice-Crystal Parhelic Circle, ±120° Parhelia & 180° Anthelion Glow (`?flags=parhelic-circle`)

- **Tool & model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-parhelic-circle`
- **Pass order:** `PASS_ORDER.clouds + 70` (`380`, strictly after `green-flash` `379` and well before `PASS_ORDER.resolve` `800`)
- **Files added (`6` brand-new files; zero edits to `packages/core`, `halo-sundogs/`, `circumzenithal-arc/`, `subsun-glint/`, or `pnpm-lock.yaml`):**
  - `packages/render/src/parhelic-circle/model.ts`
  - `packages/render/src/parhelic-circle/parhelic-circle.wgsl`
  - `packages/render/src/parhelic-circle/pass.ts`
  - `packages/render/src/parhelic-circle/pass.test.ts`
  - `packages/render/src/parhelic-circle/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-parhelic-circle.md`

## What Was Built

1. **Full-Sky Parhelic Circle & Analytical Frustum-Band Model (`model.ts`):**
   - Auto-discovered behind `?flags=parhelic-circle` at unused `PARHELIC_CIRCLE_PASS_ORDER = PASS_ORDER.clouds + 70` (`380`).
   - Activates during sunlit atmospheric ice-optics window (`sunElevRad ∈ [0.06, 0.72]`, `sunVisible > 0.08`, `density > 0.02`) on open rings, computing exact constant solar elevation `sinSunElev`, unit horizontal solar azimuth, exact left-handed Arcward camera basis matching `frame/camera.ts`, analytical frustum vertical elevation range `[minRayZ, maxRayZ]` for conservative `away-from-parhelic-band` culling, and tight vertical NDC ribbon bounds (`draw(6)`).
   - Strict `0`-draw / `0`-`writeBuffer` skips on `disabled`, `zero-viewport`, closed O'Neill `cylinder` (`ends === 'caps'`), `wrecked`, `vacuum` (`<= 0.02`), `low-sun` (`< 0.06` or `sunVisible <= 0.08`), `high-sun` (`> 0.72`), and `away-from-parhelic-band`.
   - WCAG-calm additive HDR cap (`<= 0.24`), exact `0`-byte `reducedMotion` freeze (`animTimeS === 0`), zero per-frame allocations (`112 B` uniform block).

2. **Tight-Ribbon Depth-Gated Shader & Coalesced Pass (`parhelic-circle.wgsl`, `pass.ts`):**
   - Single tight horizontal elevation-ribbon draw (`draw(6)`), automatic `shader-f16` (`pcf16`/`pcvec3`) + `f32` fallback, fast elevation-band early-out (`abs(rd.z - sinSunElev) > 0.085 || rd.z < 0.0`) **BEFORE** `textureLoad(depthTex)`, strictly open-sky reversed-Z depth gate (`sceneDepth > 1e-6 -> 0` zero terrain bleed).
   - Pure algebraic azimuth cosine (`cosRelAz = dot(rayAz, sunAz)`) rendering the 360° pearly-white parhelic ring, ±120° Parhelia mock-sun nodes (`cosRelAz = -0.5`), and 180° Anthelion glow (`cosRelAz = -1.0`) with subtle cirrus veil shimmer (zero `pow()`, zero `atan2`/`asin`/`acos`, zero derivatives, all `smoothstep(lo < hi)`).
   - Coalesces cleanly into BOTH `depthless` AND `hasReadOnlyDepth` `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA dynres-safe `applySharedColorViewport`, standalone color-only fallback on writable depth, stale `#initToken` cancellation, and idempotent `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `biome check packages/render/src/parhelic-circle/`: **PASS (`4` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/parhelic-circle/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `7/7` tests)**
  - CPU `packParhelicCircleUniformsInto`: **`0.01138 ms/frame`** (zero per-frame heap allocations)
- `@arcward/render` Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/parhelic-circle/pass.browser.test.ts`): **PASS (`1/1` file, `2/2` tests, `232 ms`, `0` GPU validation errors)**
  - Verified 360° parhelic ring, ±120° parhelia, and 180° Anthelion glow, `lastCoalesced === true`, exact `0`-px `reducedMotion` freeze (`+45 s`), `0`-draw/`0`-px skips (`low-sun`, `high-sun`, `vacuum`, `cylinder`), exact `0`-px terrain occlusion bleed (`depth = 0.25`), and **`1080p high` warm frame encode: `normalised = 0.120 ms` (`f16=true`, `software=false`, `isSoftwareWebGpuAdapter`-guarded)**.
