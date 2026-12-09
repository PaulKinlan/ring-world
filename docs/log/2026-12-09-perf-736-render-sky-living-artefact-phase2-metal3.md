# Session Log: SkyLivingArtefactPass Phase-2 Metal 3 Optimization (`#736`, `#2280`)

**Agent:** Antigravity (`hydrogen-l-tf-high`, `render-taa`)  
**Branch:** `antigravity/perf-736-render-sky-living-artefact-phase2-metal3`  
**Refs:** `#736`, `#2280`, `#180`

## Scope

Modified only files owned by `sky-living-artefact`:
- `packages/render/src/sky-living-artefact/signals.wgsl`
- `packages/render/src/sky-living-artefact/pass.ts`
- `packages/render/src/sky-living-artefact/lifecycle.test.ts`
- `docs/log/2026-12-09-perf-736-render-sky-living-artefact-phase2-metal3.md`

## Changes Implemented

1. **Pipeline `override` specialization (`SIG_KIND_MASK: u32 = 15u`):**
   - `signals.wgsl` adds `override SIG_KIND_MASK: u32 = 15u;` so fragment shaders compile monomorphic single-kind paths (`1`, `2`, `4`, `8`) or stripped multi-kind bitmask paths (e.g. `6` for vents+beacons, `7` for squares+vents+beacons) with dead signal evaluators DCE'd at pipeline creation.
   - `SkyLivingArtefactPass` maintains a pre-allocated 16-slot pipeline cache (`#specPipes`) and pending tracker (`#specPending`), tracking the packed visible `kindMask` across surviving quads in `encode()` with zero steady-state per-frame heap allocations.
   - Asynchronous specialization uses `createRenderPipelineAsync` with fallback to the default `SIG_KIND_MASK = 15` pipeline until ready (plus synchronous `createRenderPipeline` fallback), `#initToken` / `#destroyed` cancellation guards, and transient rejection retry.
2. **Vertex-hoisted angular pixel scale & algebraic/cull optimizations (`signals.wgsl`):**
   - Hoisted per-quad `pixAng` computation into `@vertex` (`@interpolate(flat) pixAng: f32`), projecting a 1-pixel vertical step (`frame.viewport.w * 2.0`) from the quad NDC center through `frame.invViewProj` to eliminate fragment `dpdx`/`dpdy`/`sqrt` per pixel.
   - Combined multi-term `exp(-a) * exp(-b)` into single-`exp(-(a + b))` calls and folded `dot(rel, perp)` into `dot(dir, perp)` where `perp` is orthogonal to `center`.
   - Added early exit in `evalBeaconQuad` when `coreArg >= 16.0` (where core + wing contribution vanishes, skipping `archCoverage` ray-cylinder intersection math on distant quad margin pixels) while preserving all NaN/division/`array` bounds/clip-plane WGSL safety guards.
3. **Evaluated & rejected `shader-f16` on Metal 3:**
   - Empirical Round 1 ablation on Apple Metal 3 showed `shader-f16` produced `103,042` `bitDiffs` / `388` pixels `> 1e-3` (`maxAbs = 0.00390625`) vs `f32` reference with negligible speedup (`2560x1440` `p50: 0.2544 ms` vs `f32 0.2553 ms`). Kept `f32`.

## Verification & Apple Metal 3 Measurements

All GPU timings measured via solo `[gpu-lock]` `timestamp-query` `ABBA` (`BATCH = 64`, `24` ABBA rounds = `48` samples/variant, `rgba16float` + `depth32float`, `gpuErrors: []`):

### Final `origin/main` vs `HEAD` Parity (`640x360 rgba16float`, `nonZeroA = 46,904..124,832`)

| Scenario | Variant (`SIG_KIND_MASK`) | `gt1e3` | `maxAbs` | `maxValA` |
| --- | --- | ---: | ---: | ---: |
| Mixed 16 quads | `HEAD_15` (`15u`) | `0` | `0.000488` | `3.3789` |
| Squares + Vents + Beacons 12 quads | `HEAD_7` (`7u`) | `0` | `0.000488` | `3.2441` |
| Beacons-only 12 quads | `HEAD_4` (`4u`) | `0` | `0.000244` | `3.2461` |
| Faults-only 12 quads | `HEAD_8` (`8u`) | `2` | `0.001953` | `3.0430` |

### Final `origin/main` vs `HEAD` GPU Time (`ms` / batched pass)

| Benchmark | `origin/main` `p10` / `p50` | `HEAD` `p10` / `p50` | Delta (`p10` / `p50`) |
| --- | --- | --- | --- |
| `2560x1440` Mixed (`15u`) | `0.2183 / 0.2742 ms` | `0.1987 / 0.2591 ms` | **`-9.0% / -5.5%`** |
| `1920x1080` Mixed (`15u`) | `0.1100 / 0.1556 ms` | `0.0976 / 0.1298 ms` | **`-11.3% / -16.6%`** |
| `2560x1440` Squares (`7u`) | `0.1523 / 0.2020 ms` | `0.1316 / 0.1654 ms` | **`-13.6% / -18.1%`** |
| `1920x1080` Squares (`7u`) | `0.0823 / 0.1057 ms` | `0.0695 / 0.0909 ms` | **`-15.5% / -14.0%`** |
| `2560x1440` Beacons (`4u`) | `0.2024 / 0.2359 ms` | `0.1090 / 0.1437 ms` | **`-46.2% / -39.1%`** |
| `2560x1440` Faults (`8u`) | `0.1560 / 0.1837 ms` | `0.1149 / 0.1399 ms` | **`-26.3% / -23.9%`** |

### Checks Passed

- `pnpm exec biome check --write packages/render/src/sky-living-artefact docs/log/2026-12-09-perf-736-render-sky-living-artefact-phase2-metal3.md` (clean)
- `pnpm --filter @arcward/render typecheck` (clean)
- `pnpm --filter @arcward/render exec vitest run --project node src/sky-living-artefact/` (`3/3` files, `19/19` tests passed)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/sky-living-artefact/pass.browser.test.ts` (`1/1` file, `2/2` tests passed on Metal 3 Chromium)
- `node tools/check/src/cli.ts` (all repo invariants passed)
- `pnpm --filter @arcward/web build` (`1001` modules built cleanly)
