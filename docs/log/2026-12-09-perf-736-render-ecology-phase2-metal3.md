# Session Log: EcologyPass Phase-2 Metal 3 & CPU Optimization (`#736`, `#2280`)

**Agent:** Antigravity (`hydrogen-l-tf-high`, `render-taa`)  
**Branch:** `antigravity/perf-736-render-ecology-phase2-metal3`  
**Refs:** `#736`, `#2280`

## Scope

Modified only files inside `packages/render/src/ecology/*` plus this log:
- `packages/render/src/ecology/ecology.wgsl`
- `packages/render/src/ecology/pass.ts`
- `packages/render/src/ecology/types.ts`
- `packages/render/src/ecology/pass.test.ts`
- `docs/log/2026-12-09-perf-736-render-ecology-phase2-metal3.md`

## Architectural & Metal 3 Empirical Findings

1. **`shader-f16` evaluated and rejected (`R1`):**
   - Enabling `f16` on `VOut.uv`/`VOut.color` and fragment polynomial (`w = 1.0 - r2`, `w^14` core) produced `426` `bitDiffs` and `6` pixels `> 1e-3` (`maxAbs = 0.002930`) due to precision amplification in `(1 - r2)^14`, with zero Metal 3 speedup (`0.000668 ms` vs `f32 0.000665 ms`). Kept pure `f32` (`0` `gt1e3`, `0` `bitDiffs` on `m1`/`m5`/`rm`).
2. **`#5060` TBDR `depthTex` visibility evaluated (`R1`, `R2`):**
   - Moving `depthTex` from `VERTEX | FRAGMENT` to `FRAGMENT`-only inflated paired `EcologyPass` GPU timestamp attribution by **`+471%`** (`0.0384 -> 0.2192 ms` unoccluded; `0.0390 -> 0.2222 ms` with terrain) due to deferred barrier attribution and lost VS center-pixel occlusion culling. Kept `VERTEX | FRAGMENT` visibility and coarse center depth-cull.
3. **Read-only hardware depth compare & `discard;` evaluated and rejected (`R1`, `R3`, `R4`, `R5`):**
   - Although `depthCompare: 'greater-equal'` (`ECO_HW_DEPTH`) improved batched dense close-up quads (`-22.4%`), single-draw real-frame `1440p` hero timing regressed **`+96.9%`** (`0.0387 -> 0.0763 ms` in R5 `hero_ro_single`) due to hardware Z-attachment stall overhead; similarly `discard;` regressed `+5.2%` in R1. Kept `createSharedColorPipelines` (`READ_ONLY_DEPTH_STENCIL` `'always'`) and `return vec4<f32>(0.0)`.
4. **Shipped GPU Wins — `ECO_KIND_MASK` + `ECO_REDUCED_MOTION` Specialization & VS Pre-Sqrt Bounds Culls (`ecology.wgsl`, `pass.ts`):**
   - Added `override ECO_KIND_MASK: u32 = 7u;` (bloom=`1`, spore=`2`, mist=`4`) and `override ECO_REDUCED_MOTION: bool = false;` to DCE unused species branches, seed rotation trig (`sin`/`cos`), pulse trig, and fragment `isSeed` selection.
   - `EcologyPass` caches specialized pipelines in pre-allocated 16-slot `#specDepthless` / `#specRoDepth` arrays with non-blocking `createRenderPipelineAsync`, default slot-`7` fallback, synchronous `createRenderPipeline` fallback, `#initToken` / `#destroyed` cancellation guards, and zero steady-state per-frame heap allocations.
   - Added pre-`sqrt` ellipsoidal/height distance early-out (`dist2 <= 1.21 || dist2 >= maxDist * maxDist || abs(rel.z) >= maxZ`) and hoisted `invBoxXY = 1.0 / boxXY`, `invBoxZ = 1.0 / boxZ`.
5. **Shipped CPU Wins (`pass.ts`, `types.ts`):**
   - Short-circuit `altitudeM >= ECOLOGY_ALTITUDE_FADE_END_M` (`140 m`) in `encode()` BEFORE `absS`, `lightAtInto`, and `computeEcologyBlendInto`.
   - Removed 3 redundant `Math.hypot` calls on already-unit trigonometric basis vectors in `packEcologyUniformsInto`.

## Verification & Apple Metal 3 Measurements

All GPU numbers measured via solo `[gpu-lock]` `timestamp-query` rotated ABBA/BAAB (`24` rounds = `48` samples/variant, `gpuErrors: []`, `origin/main` vs `HEAD` via `verify-ecology-final.mjs`):

### Final `origin/main` vs `HEAD` `rgba16float` Parity (`640x360`, terrain occluder, `nonZeroA = 660..2370`)

| Scenario | Variant (`ECO_KIND_MASK`, `ECO_REDUCED_MOTION`) | `bitDiffs` | `gt1e3` | `maxAbs` |
| --- | --- | ---: | ---: | ---: |
| All species (`6m` close box) | `HEAD_m7` (`7u, false`) | `736` | `0` | `0.000061` |
| Bloom only (`6m` close box) | `HEAD_m1` (`1u, false`) | `0` | `0` | `0` |
| Bloom + Mist (`6m` close box) | `HEAD_m5` (`5u, false`) | `0` | `0` | `0` |
| Reduced motion (`6m` close box) | `HEAD_rm` (`7u, true`) | `0` | `0` | `0` |

### Final `origin/main` vs `HEAD` Metal 3 GPU Timing (`2560x1440`, `BATCH=256` @ 128 inst, `BATCH=64` @ 2048 inst)

| Benchmark | `origin/main` `p10` / `p50` | `HEAD` `p10` / `p50` | Delta (`p10` / `p50`) |
| --- | --- | --- | --- |
| `1440p` Hero (`128` inst, `m7`) | `0.000526 / 0.000646 ms` | `0.000522 / 0.000627 ms` | **`-0.7% / -2.9%`** |
| `1440p` Bloom-only stress (`2048` inst, `m1`) | `0.006888 / 0.007069 ms` | `0.006775 / 0.007005 ms` | **`-1.6% / -0.9%`** |
| `1440p` Bloom+Mist stress (`2048` inst, `m5`) | `0.009565 / 0.009948 ms` | `0.009252 / 0.009627 ms` | **`-3.3% / -3.2%`** |
| `1440p` Reduced-motion stress (`2048` inst, `rm`) | `0.011078 / 0.011260 ms` | `0.011091 / 0.011282 ms` | `+0.1% / +0.2%` |

### Checks Passed

- `pnpm exec biome check --write packages/render/src/ecology docs/log/2026-12-09-perf-736-render-ecology-phase2-metal3.md` (clean)
- `pnpm --filter @arcward/render typecheck` (clean)
- `pnpm --filter @arcward/render exec vitest run --project node src/ecology/` (`2/2` files, `9/9` tests passed; encode CPU `best=0.0294 ms` vs `0.25 ms` real budget)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/ecology/pass.browser.test.ts` (`1/1` file, `2/2` tests passed on Metal 3; `frame CPU+submit best=0.195 ms` vs `50 ms` 10x CI cap)
- `node tools/check/src/cli.ts` (clean)
- `pnpm --filter @arcward/web build` (`1350` modules built cleanly)
