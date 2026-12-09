# Perf Phase 2 (Metal 3) — `DiggingPass`

- **Date:** 2026-12-09
- **Agent:** `[antigravity hydrogen-l-tf-high]` (`render-post`)
- **Refs:** `#736`, `#2280`
- **Branch:** `antigravity/perf-736-render-digging-phase2-metal3`
- **Scope (`owns`):** `packages/render/src/digging/{digging.wgsl,pass.ts,pass.test.ts}` and `docs/log/2026-12-09-perf-736-render-digging-phase2-metal3.md`

## What changed

1. **WGSL `override` specialization & algebraic cleanups (`packages/render/src/digging/digging.wgsl`):**
   - Added conservative defaults:
     - `override DIG_HAS_FOUNDATION: bool = true;`
     - `override DIG_HAS_ROCK: bool = true;`
     - `override DIG_DETAIL_TIER: u32 = 2u;`
     - `override DIG_LARGE_RING: bool = false;`
   - Deduplicated cylinder curvature math in `computeDigVert` (evaluating `theta`, `halfTheta`, and `sincSafe` once via `DIG_LARGE_RING` 4th-order Taylor polynomial fast path when `DIG_LARGE_RING` is true, shared identically by `@invariant pos` in `vs` and `vsPrepass`).
   - Gated `fwidth(triCoord.xy)` and foundation branches in `shadeDigFragment` and `digSurfaceRoughness` on `DIG_HAS_FOUNDATION` / `DIG_HAS_ROCK` (both evaluated in uniform override control flow).
   - Gated `microFade` (`>= 2u`) and `oct1Fade` (`>= 1u`) on `DIG_DETAIL_TIER`.
   - Guarded tangent normal perturbation with `dot(localGrad, localGrad) > 1e-8` and moved direct-sun vector normalization (`sunLen2` / `L` / `ndl`) inside `if (frame.sunDir.w > 0.0)`.
2. **Conditional `shader-f16` (`packages/render/src/digging/digging.wgsl`, `packages/render/src/digging/pass.ts`):**
   - Added `alias hf = f32;` to `digging.wgsl` and parameterized `buildDiggingShaderWgsl(useF16 = false)`.
   - `DiggingPass.init()` detects `device.features?.has('shader-f16')`: when present, prepends `enable f16;` and switches `alias hf = f16;` for `digNoise1Grad`, `digNoise2Grad`, `digPlaneBase`, `digTriplanarDetail`, `DigSurfaceDetail`, and `shadeDigFragment` color/lighting intermediates while keeping `digHash24` and vertex world/triplanar coordinate math in `f32`.
   - Added `classifyChunkMaterials()` during chunk upload (`#drainUploads`) so `hasFoundation` / `hasRock` are tracked once per dirty chunk upload with zero steady-state frame allocations.
   - Tracked `minDrawDist` (`exactMinR = hypot(hs, hu, hh) + distSag + 1.0`), `anyFoundation`, `anyRock`, and `maxDrawS` inside `#prepareFrame`, computing 5-bit `#activeSpecKey` (`32` slots) and 3-bit `#activePrepassKey` (`8` slots).
   - Added non-blocking lazy `createRenderPipelineAsync` specialization cache (`#selectLitPipeline`, `#selectPrepassPipeline`) with synchronous default pipeline fallback, `#initToken` / `#destroyed` race guards, and full array/resource reset in `#releaseGpuResources()`.
3. **`#5060` TBDR dependency check:**
   - Verified `DiggingPass` binds zero textures (`@group(0)` binds `frame` uniform buffer, `palette` uniform buffer, and `chunks` storage buffer; `ambientAt`/`shadowAt` use the zero-binding stubs), so there is no sampled depth/render-target TBDR hazard.
4. **Tests (`packages/render/src/digging/pass.test.ts`):**
   - Added unit tests for `buildDiggingShaderWgsl(false)` vs `buildDiggingShaderWgsl(true)`, `override` defaults, `shader-f16` feature detection, lazy `createRenderPipelineAsync` specialization key selection (`rock-only`, `far >= 68 m`, `prepass + litEqual`, `foundation-only`), pending deduplication, and `destroy()` stale-resolution cancellation.

## Real Apple Metal 3 ABBA & Parity (`verify-digging-final.mjs`, `n = 24`, `origin/main` vs `HEAD`)

Measured on Apple Metal 3 (`shader-f16` active, `gpuErrors: []`, `pageErrors: []`, 4 batched `encode()` draws inside `sharedColorPass` per sample):

| Scene | `origin/main` (`f32`) | `HEAD` (`f16` + spec) | Med delta | Paired delta | `bitDiffs` (`rgba16float`) | `gt1e3` | `gt1Lsb` (`> 1/255`) | `maxAbs` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `close_rock_1440` (`2560x1440`) | `0.5043 ms` | `0.4268 ms` | **-15.37%** | **-14.31%** | `4,013,178` | `327` | `15` | `0.007050` |
| `close_found_1440` (`2560x1440`) | `0.3576 ms` | `0.3215 ms` | **-10.10%** | **-9.84%** | `3,768,849` | `302` | `15` | `0.007050` |
| `close_rock_1080` (`1920x1080`) | `0.2485 ms` | `0.2108 ms` | **-15.15%** | **-14.95%** | `2,258,085` | `136` | `8` | `0.006912` |
| `far_68m_1440` (`2560x1440`) | `0.1663 ms` | `0.1577 ms` | **-5.21%** | **-5.14%** | `74,173` | `3` | `0` | `0.001099` |
| `night_rock_1440` (`2560x1440`) | `0.3710 ms` | `0.3142 ms` | **-15.31%** | **-15.52%** | `4,943,387` | `0` | `0` | `0.000389` |
| `foundation_only_1440` (`2560x1440`) | `0.1630 ms` | `0.1409 ms` | **-13.53%** | **-13.08%** | `1,664,723` | `0` | `0` | `0.000488` |

- **Metal 3 `Prepass + litEqual` vs standalone (`close_rock_1080`):** `bitDiffs = 0`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0`.
- **SwiftShader (`f32` fallback, `6/6` scenes + `prepassParity1080`):** `bitDiffs = 0`, `gt1e3 = 0`, `gt1Lsb = 0`, `maxAbs = 0`.

## Checks

- `pnpm exec biome check packages/render/src/digging/ docs/log/2026-12-09-perf-736-render-digging-phase2-metal3.md`
- `pnpm --filter @arcward/render exec tsc --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/digging/` (`3/3` files, `29/29` PASS)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/digging/pass.browser.test.ts` (`1/1` file, `4/4` PASS, `64`-chunk CPU `best=0.105 ms`)
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web run build`
