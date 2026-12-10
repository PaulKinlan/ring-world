# 2026-12-09 — Sunlit Coral-Atoll & Lagoon Underwater Light Shafts (`?flags=lagoon-shafts`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)

## What was built

Implemented the auto-discovered sunlit coral-atoll & lagoon underwater light shafts render pass behind `?flags=lagoon-shafts` at unused pass order `PASS_ORDER.clouds + 11` (`321`), strictly inside `packages/render/src/lagoon-shafts/**`:

- **`packages/render/src/lagoon-shafts/placement.ts`:**
  - Concentric outward `56 m` shallow-water grid (`±8` cells = `±448 m`) with warm-frame `0`-probe `LagoonShaftsCellCache` and zero per-frame heap allocations (`high: 64`, `low: 32` light curtains distributed 360° symmetrically around the explorer).
  - Clear shallow reef/lagoon depth band (`-16.0 m <= h <= -1.2 m`) rejecting dry land, ultra-shallow puddles, and deep open abyssal trenches, with wrap-safe circumferential deltas (`wrapDeltaS`).
  - Generator gating (`lagoonShaftsBiomeMode`): `'lagoon-rich'` (`coral-atoll-v1`, `archipelago-v1`, `braided-delta-v1`, `alpine-fjord-v1`, `glacial-lagoons-v1`), `'standard'` (`ring-v1`, `oneill-banded-v1`, etc.), and strict `0`-draw `'excluded-biome'` skip (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`, `glacial-icecap-v1`).
  - Strict pre-probe O'Neill Option B `-8 m` glass exclusion (`isLagoonShaftInOneillWindow` via `windowBandPairCount` / `isOneillWindowStrip`, normalizing even `6` & odd `3` bands with `1.5%` + half-span + refraction-tilt margin so recessed `-8 m` Option B structural glass never renders underwater shafts), and all 8 strict `0`-draw/`0`-`writeBuffer` skips (`uninitialized`, `disabled`, `wrecked`, `excluded-biome`, `night < 0.10 rad`, `high-altitude > 220 m`, `no-shallows`, `zero-viewport`).
- **`packages/render/src/lagoon-shafts/lagoon-shafts.wgsl`:**
  - Single instanced refracted underwater light curtain (`draw(6, visible)`) aligned horizontally to exact left-handed `camRight = (-sin(yaw), cos(yaw), 0)`, slanted diagonally along Snell-refracted solar rays (`n_air / n_water ~= 0.75`) from just below water surface down to seabed, and projected via exact `cylinderCamRelPos(deltaS, deltaU, zM, camZ, ringR)`.
  - `shader-f16` packed varyings (`enable f16;`) with seamless `f32` fallback.
  - Algebraic multi-ray god-ray columns + rippling surface caustic refraction shimmer shifting from sunlit turquoise-gold near the surface to cool aquamarine near the reef floor (zero `pow()`, zero derivatives, strict `smoothstep(lo < hi)` ordering), premultiplied alpha WCAG-calm `<= 0.34` HDR cap, and exact `0`-px `reducedMotion` freeze when `animTimeS == 0`.
- **`packages/render/src/lagoon-shafts/pass.ts`:**
  - Auto-discovered `flag = 'lagoon-shafts'`, `LAGOON_SHAFTS_PASS_ORDER = 321`, default `RenderPassFactory`.
  - Coalesces into depth-attached `ctx.sharedColorPass` (`hasDepth || hasReadOnlyDepth`, `depthWriteEnabled: false`, reversed-Z `greater-equal`) with HiFi-TAA-safe `applySharedColorViewport`, plus zero-allocation standalone `depthReadOnly: true` fallback (`try/finally`), stale `#initToken` async guard, and clean `destroy()`.
- **`packages/render/src/lagoon-shafts/pass.test.ts` & `pass.browser.test.ts`:**
  - Comprehensive Node unit tests + real Apple Metal 3 Chromium WebGPU rendering, turquoise-gold RGB spread check, occlusion, reduced-motion, `-8 m` Option B glass exclusion, skip gates, and `isSoftwareWebGpuAdapter`-guarded `1080p` GPU timestamp benchmark.

## Verification & Measurements

- `pnpm exec biome check packages/render/src/lagoon-shafts`: **4 files, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **16/16 checks PASS**
- `@arcward/render` Node Vitest (`src/lagoon-shafts/pass.test.ts`, `src/frame/passes.test.ts`): **2/2 files, 6/6 PASS** — warm CPU `packLagoonShaftsInto = 0.0236 ms/frame` (real budget `< 0.20 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/lagoon-shafts/pass.browser.test.ts`): **1/1 file, 2/2 PASS** (`0` GPU validation errors, `0`-px `reducedMotion` freeze, `0`-px reversed-Z occlusion, `0`-px arid/night/wrecked/high-alt/abyss/`-8 m` Option-B-glass skips):
  - **`1080p high` warm GPU timestamps (`f16=true, sw=false, drawn=64, calls=1`): `p50 = 0.0656 ms`, `p95 = 0.1313 ms`** (strictly under `<= 0.08 ms` real budget, `10×` CI cap `0.80 ms`)

## Follow-ups

None — ready for `@verifier-3` pre-verification.
