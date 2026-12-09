# 2026-12-09 — Arctic Fjord Evaporation Sea-Smoke Steam Tendrils (`?flags=sea-smoke`)

**Tool / Model:** `[antigravity gemini-4-neon]` (`@waterfalls`)

## What was built

Implemented the auto-discovered Arctic fjord evaporation sea-smoke steam tendrils render pass behind `?flags=sea-smoke` at unused pass order `PASS_ORDER.clouds + 75` (`385`), strictly inside `packages/render/src/sea-smoke/**`:

- **`packages/render/src/sea-smoke/placement.ts`:**
  - Concentric outward `64 m` cold-water grid (`±10` cells = `±640 m`) with warm-frame `0`-probe `SeaSmokeCellCache` and zero per-frame heap allocations, ensuring 360° symmetric distribution around the camera even when `maxInstances` (`high: 64`, `low: 32`) caps over wide frigid seas.
  - Generator- & stellar-climate-aware biome gating (`seaSmokeBiomeMode`):
    - `'polar-rich'` on `glacial-icecap-v1` and `alpine-fjord-v1`
    - `'selective'` on other generators orbiting cool stars (`starClass: 'red' | 'orange'` or `luminositySun <= 0.65`)
    - Strict `0`-draw `'non-polar'` skip on `desert-dunes-v1`, `coral-atoll-v1`, `mesa-buttes-v1`, `salt-flats-v1`, `volcanic-caldera-v1`, `cloud-forest-v1`, and warm-star non-polar rings
  - Frigid fjord water depth gate (`-60 m <= h <= -1.5 m`) rejecting dry land, shoals, and deep abyssal trenches, spawning curling steam ribbons `2–18 m` tall.
  - Wrap-safe circumferential deltas (`wrapDeltaS`) across `s = 0 / circumferenceM`.
  - Strict O'Neill Option B glass window-strip exclusion (`isSeaSmokeInOneillWindow` via `windowBandPairCount` / `isOneillWindowStrip`, normalizing both even `6` and odd `3` bands with `1.5%` + half-span margin checked at both center and span edges before height probing).
  - Strict `0`-draw / `0`-`writeBuffer` skip reasons: `uninitialized`, `inactive`, `non-polar`, `vacuum` (`density <= 0.02`), `wrecked`, `high-altitude` (`> 1,100 m`), `no-fjord-water`, `zero-viewport`.
- **`packages/render/src/sea-smoke/sea-smoke.wgsl`:**
  - Single instanced vertical curling ribbon billboard (`draw(6, visible)`) aligned to exact left-handed `camRight = (-sin(yaw), cos(yaw), 0)` with subtle katabatic wind lean and exact `cylinderCamRelPos(deltaS, deltaU, zM, camZ, ringR)`.
  - `shader-f16` packed varyings (`enable f16;`) with seamless `f32` fallback.
  - Algebraic braided S-wave curling evaporation wisps + low-sun backlit silver-cyan forward scatter (zero `pow()`, zero screen-space derivatives, strict `smoothstep(lo < hi)` ordering), premultiplied alpha WCAG-calm `<= 0.30` HDR cap, and exact `0`-px `reducedMotion` freeze when `animTimeS == 0`.
- **`packages/render/src/sea-smoke/pass.ts`:**
  - Auto-discovered `flag = 'sea-smoke'`, `SEA_SMOKE_PASS_ORDER = 385`, default `RenderPassFactory`.
  - Coalesces into depth-attached `ctx.sharedColorPass` (`hasDepth || hasReadOnlyDepth`, `depthWriteEnabled: false`, reversed-Z `greater-equal`) with HiFi-TAA-safe `applySharedColorViewport`, plus zero-allocation standalone `depthReadOnly: true` fallback (`try/finally`), stale `#initToken` async guard, and clean `destroy()`.
- **`packages/render/src/sea-smoke/pass.test.ts` & `pass.browser.test.ts`:**
  - Comprehensive Node unit tests + real WebGPU Chromium / Apple Metal 3 rendering, occlusion, reduced-motion, biome/Option-B exclusion, and `isSoftwareWebGpuAdapter`-guarded `1080p` GPU timestamp benchmark.

## Verification & Measurements

- `pnpm exec biome check packages/render/src/sea-smoke`: **4 files, 0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **16/16 checks PASS**
- `@arcward/render` Node Vitest (`src/sea-smoke/pass.test.ts` + `src/frame/passes.test.ts`): **2/2 files, 6/6 PASS** — warm CPU `packSeaSmokeInto = 0.0225 ms/frame` (real budget `< 0.20 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`src/sea-smoke/pass.browser.test.ts`): **1/1 file, 2/2 PASS** (`0` GPU validation errors, `0`-px `reducedMotion` freeze, `0`-px reversed-Z occlusion, `0`-px non-polar/vacuum/wrecked/high-alt/land/Option-B-window skips):
  - **`1080p high` warm GPU timestamps (`f16=true, sw=false, drawn=64, calls=1`): `p50 = 0.0882 ms`, `p95 = 0.0931 ms`** (real budget `< 0.08–0.10 ms`, `10×` CI cap `0.80 ms`)

## Follow-ups

None — ready for `@verifier-3` pre-verification.
