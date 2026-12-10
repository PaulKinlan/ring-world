# 2026-12-09 — Metal 3 X-Ray & Pass Hygiene: `building`, `horizon-skirt`, `system-space`, `transit-ride` (`Refs #736, #2280`)

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Branch:** `antigravity/perf-736-render-building-skirt-system-transit-metal3` (rebased cleanly onto `7e05d77ca5c7b967a8b20dbaedd3927ec697a76a`, including `#3626` `a80c3ec91` `horizon-skirt` valley occlusion + `applySharedColorViewport`)
- **Scope:** `packages/render/src/{building,horizon-skirt,system-space,transit-ride}/{pass.ts,*.test.ts}` (`8` files) + this log (`1` file); `0` `.wgsl` edits (all `4` shaders verified Pareto `< 5%` on real Apple Metal 3).

## 1. Real Apple Metal 3 Shader Profiling (R1 & R2, `hasF16: true, hasTs: true, useSwift: false, gpuErrors: []`)

Both R1 (`k=1` / `k=4`, `n=16` interleaved paired runs) and R2 (`kDraws=8` single-pass ALU magnifier, `n=8` paired runs) harnesses passed `--dry --swift`, `--swift` parity/validation, and real Apple Metal 3 execution with `gpuErrors: []`:

### `packages/render/src/horizon-skirt/skirt.wgsl`
- **R1 (`optA_f16`: `skf16`/`skvec3` FS math + `exp2(log2(...) * 2.2)`, `100% <= 1e-3`, `maxAbs=0.000046`, `0` NaNs across `125,019` active pixels):**
  - `hs_A_dup`: `+0.02%` (`2560x1440`, `baseMedMs=1.9657`, `varMedMs=1.9651`), `+0.03%` (`1920x1080`, `baseMedMs=0.8054`, `varMedMs=0.7936`)
  - `hs_optA_f16_k1`: `+0.01%` (`2560x1440`, `0.7755->0.7757 ms`), `+0.01%` (`1920x1080`, `0.8465->0.851 ms`)
  - `hs_optA_f16_k4`: `+0.1%` (`2560x1440`, `1.0207->1.0217 ms`), `+0.06%` (`1920x1080`, `0.8364->0.8001 ms`)
  - `hs_diag_nowater`: `0%` (`2560x1440`), `-0.03%` (`1920x1080`)
- **R2 (`K=8` single-pass, `depthCompare: 'always'`):**
  - `hs_noop_vs_base` (`depthCompare` baseline overhead check): `+97.71%` (`2560x1440`, `1.2633->2.4905 ms`), `+22.89%` (`1920x1080`, `0.8981->1.0524 ms`)
  - `hs_triv_vs_base` (replacing full `fs()` with constant color): `+41.4%` (`2560x1440`, `0.884->1.2601 ms`), `+22.33%` (`1920x1080`, `0.8728->1.0461 ms`) — FS math is pass-overhead bound.
  - `hs_optB_f16_8x` (VS-hoisted flat varyings + `f16`, `100% <= 1e-3`, `maxAbs=0.000046`): regressed `+1.16%` (`2560x1440`, `2/8` wins) and `+7.31%` (`1920x1080`, `0/8` wins).
- **Verdict:** Empirically Pareto (`0` `.wgsl` edits).

### `packages/render/src/system-space/system-space.wgsl`
- **R1 (`optA_f16`: `open_optA_f16` `99.9926% <= 1e-3`, `maxAbs=0.001953`; `on_optA_f16` `99.6328%`, `maxAbs=0.006836`; `f32` `100%`, `0` NaNs across `172,800` pixels):**
  - `ss_open_A_dup`: `0%` (`2560x1440` & `1920x1080`)
  - `ss_open_optA_k1`: `-0.01%` (`2560x1440`, `5.0313->5.0307 ms`), `0%` (`1920x1080`)
  - `ss_oneill_optA_k1`: `0%` (`2560x1440` & `1920x1080`)
- **R2 (`K=8` single-pass):**
  - `ss_noop_vs_open_8x`: `+8.07%` (`2560x1440`), `+8.22%` (`1920x1080`) (~`1%` ALU above pass/ROP baseline per draw)
  - `ss_noop_vs_oneill_8x`: `+10.16%` (`2560x1440`), `+8.31%` (`1920x1080`)
  - `ss_diag_nostars_8x`: `-1.1%` (`2560x1440`), `-0.83%` (`1920x1080`) across `8` draws (~`0.1%` per single draw)
- **Verdict:** Empirically Pareto (`0` `.wgsl` edits).

### `packages/render/src/transit-ride/transit-ride.wgsl`
- **R1 (`tube_optA_f16` `99.7235% <= 1e-3` / `rim_optA_f16` `99.8681% <= 1e-3` failed `>= 99.99%`; `f32` `100%`, `0` NaNs across `172,800` pixels):**
  - `tr_tube_A_dup`: `+0.01%` (`2560x1440`), `0%` (`1920x1080`)
  - `tr_tube_optA_k1`: `+0.06%` (`2560x1440`), `+0.07%` (`1920x1080`)
  - `tr_rim_optA_k1`: `+0.01%` (`2560x1440`), `+0.07%` (`1920x1080`)
- **R2 (`K=8` single-pass):**
  - `tr_noop_vs_base_8x`: `+8.16%` (`2560x1440`), `+8.81%` (`1920x1080`) (~`1%` ALU per single draw)
  - `tr_optB_f32vs_8x` (`100% <= 1e-3`, `maxAbs=0.000244`): regressed `+0.45%` (`2560x1440`, `0/8` wins) and `+0.46%` (`1920x1080`, `0/8` wins)
- **Verdict:** Empirically Pareto (`0` `.wgsl` edits).

### `packages/render/src/building/building.wgsl`
- **R1 (`optA_vsHoist`, `100% <= 1e-3`, `maxAbs=0.000977`, `0` NaNs across `33,825` pixels):**
  - `bldg_A_dup`: `+0.01%` (`2560x1440`), `+0.02%` (`1920x1080`)
  - `bldg_optA_k1`: `-0.09%` (`2560x1440`, `14/16` wins), `-0.16%` (`1920x1080`, `15/16` wins)
  - `bldg_diag_noweather`: `+0.01%` (`2560x1440`), `+0.03%` (`1920x1080`)
  - `bldg_diag_noamb`: `-0.02%` (`2560x1440`), `+0.01%` (`1920x1080`)
- **R2 (`K=8` single-pass, `depthCompare: 'always'`):**
  - `bldg_noop_vs_base_8x`: `+22.01%` (`2560x1440`), `+26.24%` (`1920x1080`) (~`2.8%–3.3%` ALU per draw)
  - `bldg_noweath_8x`: `-3.19%` (`2560x1440`), `-2.35%` (`1920x1080`) across `8` draws (`-0.40%` / `-0.29%` per single draw)
- **Verdict:** Empirically Pareto (`0` `.wgsl` edits).

## 2. Pass & Test Hygiene Hardening (`8` `.ts` files, `expect(` delta `+14 -0`)

- **`packages/render/src/building/{pass.ts,building.test.ts}`:**
  - Replaced `GPUShaderStage` / `GPUBufferUsage` global references in `pass.ts` with numeric WebGPU bitflags (`GPU_STAGE_*`, `GPU_USAGE_*`).
  - Added `safeDestroy` / `safeRelease` teardown helpers.
  - Moved `!ctx?.view`, `!ctx.frameUniforms`, and shared/standalone pass availability checks (`shared`, `encoder.beginRenderPass`, `colorView`, `depthView`) before `#packPartTable()` / `writeBuffer` / `#shadows.flush()` / bind-group creation so malformed frames skip GPU uploads cleanly.
  - Added Node unit regression test verifying standalone malformed-frame guard skips `writeBuffer`.
- **`packages/render/src/horizon-skirt/{pass.ts,pass.test.ts}`:**
  - Replaced `GPUShaderStage` / `GPUBufferUsage` / `GPUTextureUsage` globals with numeric WebGPU bitflags (`GPU_STAGE_*`, `GPU_USAGE_*`, `GPU_TEX_COPY_DST = 0x02`, `GPU_TEX_BINDING = 0x04`), creating `indexBuffer` unconditionally without requiring `GPUBufferUsage` global, and deferring `this.#device = device` assignment until `init()` resource creation completes.
  - Added `safeDestroy` helper, checked `!ctx.frameUniforms` in `#prepareFrame()`, and validated `useEqual` / `canCoalesce` / standalone `beginRenderPass`, `colorView`, `depthView` before `#prepareFrame()` / `writeBuffer`.
  - Added Node unit regression test verifying malformed standalone frames skip `writeBuffer`.
- **`packages/render/src/system-space/{pass.ts,system-space.test.ts}`:**
  - Replaced `GPUShaderStage` / `GPUBufferUsage` globals with numeric WebGPU bitflags and added `safeDestroy`.
  - Checked `!ctx?.view` and shared/standalone pass availability (`shared`, `encoder.beginRenderPass`, `colorView`) before `buildSystemSpaceUniformsInto()` / `writeBuffer`.
  - Added Node unit regression test verifying malformed standalone frames skip `writeBuffer`.
- **`packages/render/src/transit-ride/{pass.ts,transit-ride.test.ts}`:**
  - Replaced `GPUShaderStage` / `GPUBufferUsage` globals with numeric WebGPU bitflags and added `safeDestroy`.
  - Checked shared/standalone pass availability (`canCoalesce`, `encoder.beginRenderPass`, `colorView`) before `computeTransitRideUniformsInto()` / `writeBuffer`.
  - Added Node unit regression test verifying malformed standalone frames skip `writeBuffer`.

## 3. Sequential Metal 3 Browser Tests (`--project chromium-isolated --no-file-parallelism`)

1. `src/building/pass.browser.test.ts`: **4 passed (4)** (`344ms` test time; `laptop p50=0.1392 ms`, `hero p50=0.3120 ms`, `f16=true, sw=false`, `frozenDiffBytes=0`, `optionBFiltered=true`)
2. `src/horizon-skirt/pass.browser.test.ts`: **4 passed (4)** (`252ms` test time; `encodeMs=0.006`)
3. `src/system-space/pass.browser.test.ts`: **3 passed (3)** (`409ms` test time; `laptop p50=0.4385 ms`, `hero p50=0.7438 ms`)
4. `src/transit-ride/pass.browser.test.ts`: **2 passed (2)** (`247ms` test time; `warm frame encode best=0.130 ms, f16=true, sw=false`)

## 4. Verification Protocol Run After Final File Edit

- `biome check --vcs-enabled=false` on the `8` edited `.ts` files
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node src/building src/horizon-skirt src/system-space src/transit-ride`
- `pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=4`
- `node --experimental-strip-types tools/check/src/cli.ts`
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web build`
- Clean `9`-file scope check, `0` `#8544` IP additions, `0` banned test tokens, and `git merge-tree --write-tree origin/main HEAD` (`MT_MAIN_RC=0`).
