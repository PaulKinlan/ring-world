# 2026-12-09 — Wind-Blown Golden Desert Dune-Crest Sand Saltation & Ridge Streamers (`?flags=dune-saltation`)

- **Tool & model:** Antigravity (`gemini-4-neon`), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-render-dune-saltation`
- **Pass order:** `PASS_ORDER.clouds + 60` (`370`, strictly after `river-rapids` `369` and well before `PASS_ORDER.resolve` `800`)
- **Files added (`6` brand-new files; zero edits to `packages/core`, `sand-devils/`, `alpine-spindrift/`, or `pnpm-lock.yaml`):**
  - `packages/render/src/dune-saltation/placement.ts`
  - `packages/render/src/dune-saltation/dune-saltation.wgsl`
  - `packages/render/src/dune-saltation/pass.ts`
  - `packages/render/src/dune-saltation/pass.test.ts`
  - `packages/render/src/dune-saltation/pass.browser.test.ts`
  - `docs/log/2026-12-09-feat-render-dune-saltation.md`

## What Was Built

1. **Wrap-Safe Concentric Dune-Crest Finder & Generator-Aware Aridity Gating (`placement.ts`):**
   - Auto-discovered behind `?flags=dune-saltation` at unused `DUNE_SALTATION_PASS_ORDER = PASS_ORDER.clouds + 60` (`370`).
   - Generator-aware classification (`classifyDuneSaltationGenerator`):
     - `'arid-rich'`: `desert-dunes-v1`, `mesa-buttes-v1`, and low-ocean arid rings (`oceanFraction <= 0.18`), populating up to `96` streamers on `high` (`48` on `low`).
     - `'selective'`: selective dry sandy crests on temperate/habitat rings.
     - `'non-arid'` (strict `0`-draw / `0`-probe skip): `glacial-icecap-v1`, `coral-atoll-v1`, `alpine-fjord-v1`, and `braided-delta-v1`.
   - Concentric outward shell search (`48 m` cells, `±8` shells = `±384 m` range) with warm-frame `0`-probe cache and zero per-frame heap allocations, projecting low-lying `18..56 m` sand streamers skimming strictly `0.5–14 m` AGL above dune crests along the ring-scale Coriolis wind vector (`computeCoriolisWindDir`).
   - Strict O'Neill Option B glass window-strip exclusion (`isDuneSaltationInOneillWindow`) supporting both even (`bands: 6`) and odd (`bands: 3`) strip counts, verifying BOTH crest center AND downwind streamer tip + `1.5%` angular safety margin before probing terrain.
   - Strict `0`-draw / `0`-`writeBuffer` skips on `inactive`, `zero-viewport`, `vacuum` (`density <= 0.02`), `wrecked`, `non-arid`, `night`, `high-altitude` (`> 320 m AGL`), and `no-dunes`.

2. **Single-Draw Backlit Golden Saltation Shader & Pass (`dune-saltation.wgsl`, `pass.ts`):**
   - Single instanced draw (`draw(6, visible)`), automatic `shader-f16` (`dsf16`/`dsvec4`) + `f32` fallback, exact `cylinderCamRelPos`, left-handed Arcward camera-facing horizontal thickening so streamers never collapse edge-on, algebraic drifting grain ribbons + Henyey-Greenstein backlit golden Mie glow (`g = 0.58`, zero `pow()`, zero derivatives, strict `smoothstep(lo < hi)`), premultiplied alpha WCAG-calm HDR cap (`0.34`), and exact `0`-byte & `0`-px `reducedMotion` freeze (`14.5 s`).
   - Coalesces cleanly into depth-attached or `hasReadOnlyDepth` `ctx.sharedColorPass` with HiFi-TAA dynres-safe `applySharedColorViewport`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, standalone `depthReadOnly: true` fallback, stale async `#initToken` cancellation, and idempotent `destroy()`.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `wgsl`, `layers`, `exports`, `perf-now`, `test-hygiene`)**
- `biome check packages/render/src/dune-saltation/`: **PASS (`4` files, `0` issues)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/dune-saltation/pass.test.ts`, `src/frame/passes.test.ts`): **PASS (`2/2` files, `9/9` tests)**
  - Warm CPU `packDuneSaltationInto`: **`0.0158 ms/frame`** (`cacheHit=true`, `probes=0`, vs `0.15 ms` target budget)
- `@arcward/render` Real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/dune-saltation/pass.browser.test.ts`): **PASS (`1/1` file, `3/3` tests, `221 ms`, `0` GPU validation errors)**
  - Verified backlit golden-ochre streamers (`R > G > B`), `lastCoalesced === true`, live wind drift vs exact `0`-px `reducedMotion` freeze (`+24 s`), `0`-draw/`0`-px skips (`non-arid` `glacial-icecap-v1`, `night`, `high-altitude`, `vacuum`, `wrecked`), reversed-Z foreground occlusion (`0` leak), O'Neill Option B Land Strip active vs Window Strip `0`-draw/`0`-px skip, and **`1080p high` warm frame encode: `normalised = 0.115 ms` (`f16=true`, `streamers=96`, `cacheHit=true`, `probes=0`, `software=false`, `isSoftwareWebGpuAdapter`-guarded)**.
