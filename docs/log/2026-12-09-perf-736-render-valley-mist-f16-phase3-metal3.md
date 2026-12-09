# 2026-12-09 — ValleyMistPass Phase 3 Apple Metal 3 & Conditional `shader-f16` Optimization (`Refs #736, #2280`)

**Tool / Model:** `[antigravity auto]` (`@render-post`)
**Branch:** `antigravity/perf-736-render-valley-mist-f16-phase3-metal3`
**Scope (`owns`):** `packages/render/src/valley-mist/{valley-mist.wgsl,pass.ts,pass.test.ts}` + this log.

## Summary

Profiled and optimized `ValleyMistPass` (`?flags=valley-mist`, order `302`) on real Apple Silicon Metal 3 hardware using clock-locked `ABBA`/`BAAB` GPU `timestamp-query` quartets (`--enable-dawn-features=disable_timestamp_query_quantization`, `2` disjoint `rgba16float` targets, `batch = 4` coalesced TBDR steady-state plus `batch = 1` standalone) across four `1440p` and `1080p` dawn/dusk/high-peak scenes.

### Metal 3 X-Ray Anatomy (`1440_dawn_valley`, `0.138 ms/draw` baseline)

| Component | Baseline Share | Finding |
| --- | --- | --- |
| TBDR + `depth` load floor (`X_trivFS`) | `0.043 ms` (`31%`) | Drops to `0.033 ms` (`24%`) with hardware early-Z (`depthCompare: 'less'`) |
| 2-octave `vmFbm2` wisps (`X_noFbm2`) | `0.043 ms` (`31%`, `34.5%` on dusk basin) | Dominated by 8 integer corner hashes + `u32 -> float` conversions |
| Unproject + curvature + `avgExp` + `tau` + branches | `0.043 ms` (`31%`) | 4 rarely-taken early-return branches + full `mat4 * vec4` unproject |
| `vmHgPhase` + golden/ambient lighting (`X_noLighting`) | `0.0095 ms` (`7%`) | Mie denominator near sun disk requires `f32` to avoid cancellation drift |

### Kept Optimizations (Every One Verified on Metal 3)

1. **Hardware Early-Z Sky Culling + `override VM_EARLY_Z: bool` Dead-Code Specialization (`valley-mist.wgsl`, `pass.ts`):**
   - Vertex shader outputs reversed-Z plane `z = 1e-6`.
   - The `readOnlyDepth` pipeline (`depthWriteEnabled: false`, `depthCompare: 'less'`) hardware-rejects every sky pixel (`depth <= 1e-6`) before fragment launch and specializes `VM_EARLY_Z: 1` to dead-code-eliminate the redundant in-shader `if (depth <= 1e-6)` check (standalone pass also attaches `ctx.depthView` with `depthReadOnly: true`, while depthless `sharedColorPass` keeps `VM_EARLY_Z: 0`).
   - Isolated win: **`-5.43%` to `-14.48%`** (`maxAbs <= 0.000244`, `gt1e3 = 0`).
2. **Vertex-Interpolated `vec3<f32>` `rayDir` Unprojection (`valley-mist.wgsl`, `pass.ts`):**
   - Replaces per-pixel `invDims`/`uv`/`ndc` + `mat4 * vec4` `unprojectReversedZ` with a single interpolated `vec3<f32>` `rayDir = invViewProj[0,1,3].xyz` scaled by uniform preamble `nearM / max(depth, 1e-6)` (`nearM = 1 / invViewProj[2].w`, guarded for `|invNear| <= 1e-12`).
   - Updated bind-group layout binding `0` visibility to `VERTEX | FRAGMENT`.
   - Isolated win: **`-1.08%` to `-3.46%`** (`maxAbs <= 0.000488`, `gt1e3 = 0`).
3. **Eliminated Rarely-Taken Divergent Early-Return Branches (`valley-mist.wgsl`):**
   - Removed low-hit-rate `dist2 <= 4.0`, `nearFade <= 1e-4`, `basinWeight <= 1e-4`, and `alpha <= 1e-4` execution-mask checkpoints while retaining the high-value sky (`depth <= 1e-6`) and high-mountain (`camH > ceilingM * 1.8 && hitH > ceilingM * 1.25`) early-outs.
   - Isolated win: **`-0.55%` to `-6.74%`** (`maxAbs = 0`, `gt1e3 = 0`).
4. **Factored 4-Corner Lattice Hash + Conditional `shader-f16` with Zero-Swizzle `bitcast<vec2<f16>>` Pack (`valley-mist.wgsl`, `pass.ts`):**
   - `buildValleyMistShaderWgsl(Boolean(device.features?.has('shader-f16')))` preserves pure-`f32` fallback (`VALLEY_MIST_SHADER_WGSL === buildValleyMistShaderWgsl(false)`).
   - Factors repeated `ux * K1` / `uy * K2 ^ saltK` across the 4 corners (`2` muls/octave instead of `12`) and reuses `p - f` instead of calling `fract(p)` after `floor(p)`.
   - On `shader-f16` devices, packs `(ha, hc)` and `(hb, hd)` directly into IEEE-754 `[1.0h, 2.0h)` via zero-swizzle `bitcast<vec2<f16>>(0x3c003c00u | ((h0 >> 14u) & 0x03ffu) | ((h1 << 2u) & 0x03ff0000u))` (folding `-1.0h` into `0.16h + 0.42h * wisp`), and evaluates `nearFade`, `peakClear`, `basinWeight`, `tau`, `vmAlphaFromTau` (`exp2(-min(tau, 8.0h) * 1.442695h)`), and final color/premultiplied output in `f16` while keeping ray unprojection, `hitH`, `avgExp`, lattice integer hashing, and Mie `vmHgPhase` in `f32`.
   - Isolated `shader-f16` win over already-optimized `opt_f32`: **`-4.0%` to `-6.4%`** (`>= 99.99989%` within `1e-3`, `0` NaNs).

### Empirically Rejected on Apple Metal 3

| Candidate | Metal 3 Result | Reason Rejected |
| --- | --- | --- |
| `discard;` on zero-mist exits (`C2_discard`) | **`+8.1%` to `+62.9%` slower** (`+79.6%` depthless) | TBDR execution-mask stall & disabled fast tile writeback |
| 4-`vec4` `@interpolate(flat)` VS-hoisted uniforms (`C1_vsHoist`) | **`+2.5%` to `+8.7%` slower** | Defeats Apple Metal 3's hardware preamble shader and adds varying traffic/register pressure |
| `u32 -> f16` scaled hash (`B5_f16_vnoise`) | **`+2.0%` to `+3.1%` slower** | Extra shift + `u32 -> f16` conversion; beaten `~5%` by `bitcast<vec2<f16>>` |
| `bitcast<f32>` hash on `f32` path (`R_bitcastF32`) | **`+2.4%` to `+2.7%` slower** | Slower than native `u32 -> f32` + multiply on M-series |
| `f16` `vmHgPhase` (`F16_acbd_f16Ph`) | `912–1,287` pixels `> 1e-3` (`maxAbs 0.002686`) | Forward Mie denominator cancellation near sun disk |
| `f16` `avgExp`, `vec2` `constPhase`, branchless `fastAvgExp`, `noClamp` | **`+0.5%` to `+1.6%` slower** | Slower than original `f32` `avgExp`/`vmHgPhase`/`clamp` |

## Final Metal 3 Verification (`origin/main` vs live `HEAD`)

Measured with `verify-valley-mist-final.mjs` (`16` ABBA/BAAB quartets = `32` samples/variant, `batch = 4` coalesced `roDepth` + `batch = 1` standalone, full `100%`-pixel readback parity across `13,132,800` pixels, `gpuErrors = []`, `pageErrors = []`, `nans = 0`):

| Scene | Mode | `selfCheck` (paired) | `origin/main` | **`opt_f16` (`HEAD`)** | **`opt_f32` (`HEAD`)** | Full-Frame Parity (`opt_f16` / `opt_f32`) |
| --- | --- | --- | --- | --- | --- | --- |
| `1440_dawn_valley` (`2560x1440`) | Coalesced `roDepth` | `0.00%` | `0.1376 ms` | **`0.1107 ms` (`-19.53%` / `-19.64%` paired)** | **`0.1176 ms` (`-14.79%` / `-14.84%`)** | `99.999891%` (`gt1e3=4`, `maxAbs 0.001465`) / `100%` (`gt1e3=0`, `maxAbs 0.000488`) |
| `1440_dusk_basin` (`2560x1440`) | Coalesced `roDepth` | `+0.05%` | `0.1641 ms` | **`0.1329 ms` (`-19.03%` / `-19.38%` paired)** | **`0.1402 ms` (`-14.27%` / `-14.41%`)** | `100.000000%` (`gt1e3=0`, `maxAbs 0.000977`) / `100%` (`gt1e3=0`, `maxAbs 0.000244`) |
| `1440_flying_peaks` (`2560x1440`) | Coalesced `roDepth` | `+0.23%` | `0.0982 ms` | **`0.0716 ms` (`-27.07%` / `-27.54%` paired)** | **`0.0772 ms` (`-23.95%` / `-25.11%`)** | `100.000000%` (`gt1e3=0`, `maxAbs 0.000977`) / `100%` (`gt1e3=0`, `maxAbs 0.000488`) |
| `1080_dawn_laptop` (`1920x1080`) | Coalesced `roDepth` | `+0.02%` | `0.0781 ms` | **`0.0626 ms` (`-19.82%` / `-19.67%` paired)** | **`0.0662 ms` (`-14.86%` / `-14.89%`)** | `100.000000%` (`gt1e3=0`, `maxAbs 0.000977`) / `100%` (`gt1e3=0`, `maxAbs 0.000488`) |
| Standalone (`batch = 1`) | `dl` -> `roDepth` Early-Z | — | `0.1680 / 0.1960 / 0.1326 / 0.0935 ms` | **`-10.89%` / `-12.26%` / `-11.47%` / `-13.75%`** | — | `0` WebGPU validation errors |
| Depthless (`hasDepth: false`, `batch = 4`) | Depthless `VM_EARLY_Z=0` | — | `0.1389 / 0.1645 / 0.0974 / 0.0778 ms` | **`-9.23%` / `-12.82%` / `-12.52%` / `-10.06%`** | — | — |

## Verification

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/valley-mist/pass.browser.test.ts src/wgsl/wgsl-compile.browser.test.ts` — **`2/2` files, `3/3` Metal 3 browser tests PASS** (`valleyDelta=8.68 peakDelta=0.00 skyDelta=0.00`, `1080p high cpuP50=0.010 ms`, `0` WebGPU validation errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/valley-mist/` — **`1/1` file, `5/5` tests PASS** (`CPU pack: 117 ns/frame`).
- `pnpm exec biome check packages/render/src/valley-mist/ docs/log/2026-12-09-perf-736-render-valley-mist-f16-phase3-metal3.md` — `0` issues.
- `pnpm --filter @arcward/render exec tsc --noEmit` — `0` errors.
- `node tools/check/src/cli.ts` — all repo checks PASS.
- `pnpm --filter @arcward/web run build` — clean build.
