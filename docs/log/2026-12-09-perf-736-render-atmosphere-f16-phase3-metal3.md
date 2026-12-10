# Phase 3 `shader-f16` & TBDR Profiling: `AtmospherePass` (`Refs #736, #2280`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`@render-trees`)
- **Branch:** `antigravity/perf-736-render-atmosphere-f16-phase3-metal3`
- **Owned Files Modified:**
  - `packages/render/src/atmosphere/atmosphere.wgsl`
  - `packages/render/src/atmosphere/pass.ts`
  - `packages/render/src/atmosphere/pass.test.ts`
  - `docs/log/2026-12-09-perf-736-render-atmosphere-f16-phase3-metal3.md`

## Architectural & TBDR X-Ray Findings (Apple Metal 3)

### 1. Bandwidth Floor & Early-Z Verification (`ablate-atmosphere-r2.mjs`, Cool-Paced Metal 3 ABBA)
- **`X_noop` fragment X-ray (`return vec4<f32>(0.0, 0.0, 0.0, 1.0)`):**
  - `1080p_laptop_day`: `a0 = 0.2496 ms` vs `X_noop = 0.2415 ms` (`-3.27%` paired -> `~97%` TBDR `rgba16float` load/store + depth load floor, only `~8 us` shader ALU).
  - `1440p_hero_day`: `a0 = 0.4702 ms` vs `X_noop = 0.4524 ms` (`-3.78%` paired -> `~18 us` shader ALU).
  - `1440p_fly_high`: `a0 = 0.4998 ms` vs `X_noop = 0.4698 ms` (`-6.06%` paired -> `~30 us` shader ALU).
  - `1080p_dense_small`: `a0 = 0.3096 ms` vs `X_noop = 0.2890 ms` (`-6.70%` paired -> `~21 us` shader ALU).
- **TBDR Early-Z (`depthReadOnly: true`, `depthCompare: 'less'` vs no depth stencil):** Removing `depthReadOnly` Early-Z regressed `+5.55%` on `1080p_laptop_day` (`0.4115 -> 0.4335 ms`) and `+3.60%` on `1440p_hero_day` (`0.6691 -> 0.6939 ms`). Preserved `depthReadOnly: true` Early-Z.

### 2. Landed Optimizations (`atmosphere.wgsl`, `pass.ts`)
1. **Conditional `shader-f16` (`buildAtmosShaderWgsl(useShaderF16)` in `pass.ts`, `hf` / `hvec3` / `hvec4` in `atmosphere.wgsl`):**
   - Gates `enable f16;` strictly on `Boolean(device.features?.has('shader-f16'))` in `AtmospherePass.init()`, preserving `ATMOS_SHADER_WGSL = buildAtmosShaderWgsl(false)` pure `f32` fallback.
   - Keeps depth reconstruction, `ray`, `rayLenSq`, `invRayLen`, `distM`, `dClip`, `a`/`b`/`discAir`, `m1`/`m2`, `lutUv`, `phiHit`, and `hitSNorm`/`hitUNorm` in `f32`; scopes `f16` cleanly to `evalNearSlabLut` (`T1`, `nightGlow`, `skyLight`, `rgba16float` `scatterRgb`), `T2`, `farScatter`, `nearScatter`, `totalT`, and `totalInScatter`.
2. **Specialization-gated depth clamp removal & deferred `dir` (`atmosphere.wgsl`):**
   - In specialized `ATMOS_SLAB_MODE != 0u` render passes (`colorAttachments` and `depthStencilAttachment` in the same `GPURenderPassDescriptor` share exact pixel dimensions by WebGPU specification), `depthPx = vec2<i32>(in.pos.xy)` directly avoids `textureDimensions(depthTex, 0)` and `clamp` while keeping the guard in raw `ATMOS_SLAB_MODE == 0u`.
   - Computes `absDyDist = abs(ray.y) * invDepth` and tests `ray.z <= 0.0` before deferring `let dir = ray * invRayLen;` past the `ATMOS_SLAB_MODE == 1u` ground fast path.

## Final Measurements (`verify-atmosphere-final.mjs`, Apple Metal 3 & SwiftShader)

Cool-paced 1-quad Metal 3 ABBA (`selfCheck` noise floor `-0.01%..-0.05%` paired in R3) comparing `origin/main` vs live `AtmospherePass` (`hasF16: true`, `errors: []`):

| Scenario | `origin/main` -> New (P10) | `origin/main` -> New (Med) | Paired Δ | `rgba16float` Parity (Pipe & Live Class) |
| --- | --- | --- | --- | --- |
| `1080p_laptop_day` | `0.3163 -> 0.3163 ms` (`+0.01%`) | `0.3373 -> 0.3251 ms` (`-3.59%`) | **`-0.08%`** | `gt1Lsb: 0`, `gt1e3: 0`, `maxAbs: 0.000122` |
| `1440p_hero_day` | `0.6285 -> 0.6216 ms` (`-1.10%`) | `0.7341 -> 0.7349 ms` (`+0.11%`) | **`-0.08%`** | `gt1Lsb: 0`, `gt1e3: 0`, `maxAbs: 0.000122` |
| `1080p_eclipse_night` | `0.3634 -> 0.3630 ms` (`-0.10%`) | `0.3718 -> 0.3717 ms` (`-0.01%`) | **`-0.01%`** | `gt1Lsb: 0`, `gt1e3: 0`, `maxAbs: 0.000122` |
| `1440p_fly_high` | `0.6928 -> 0.6909 ms` (`-0.27%`) | `0.8043 -> 0.8017 ms` (`-0.32%`) | **`-0.32%`** | `bitDiffs: 0`, `gt1Lsb: 0`, `gt1e3: 0`, `maxAbs: 0` |
| `1080p_dense_small` | `0.5061 -> 0.5054 ms` (`-0.14%`) | `0.5251 -> 0.5187 ms` (`-1.23%`) | **`-0.16%`** | `gt1Lsb: 0`, `gt1e3: 0`, `maxAbs: 0.000122` |

- **SwiftShader pure `f32` fallback (`--swift`, `hasF16: false`):** `bitDiffs: 0`, `gt1Lsb: 0`, `gt1e3: 0`, `maxAbs: 0` across all `5/5` scenarios (pipeline and live `AtmospherePass`).

## Verification Checks
- `pnpm exec biome check packages/render/src/atmosphere/` — PASS (`11` files)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=1 src/atmosphere/` — PASS (`3/3` files, `19/19` tests)
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --maxWorkers=1 src/atmosphere/pass.browser.test.ts` — PASS (`1/1` file, `7/7` tests on `apple metal-3`, `golden diff: 0.00%`, `CPU: 0.695 ms`)
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS
- `node tools/check/src/cli.ts` — PASS
- `pnpm --filter @arcward/web build` — PASS
