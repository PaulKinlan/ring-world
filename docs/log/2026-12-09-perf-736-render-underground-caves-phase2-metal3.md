# UndergroundCavesPass Phase 2 Apple Metal 3 Optimization (`#736`, `#2280`)

**Tool & model:** `[antigravity hydrogen-l-tf-high]`  
**Branch:** `antigravity/perf-736-render-underground-caves-phase2-metal3`  
**Scope:** `packages/render/src/underground-caves/{underground-caves.wgsl,pass.ts,pass.test.ts}` + `docs/log/2026-12-09-perf-736-render-underground-caves-phase2-metal3.md`

## What I Did

Profiled `UndergroundCavesPass` (`underground-caves.wgsl`, `pass.ts`) on real headless Chrome Apple Metal 3 (`1920x1080` and `2560x1440`, `CAVE_GLOW_HIGH_COUNT = 320`, paired with an upstream reversed-Z depth clear pass in the same command buffer) using interleaved ABBA timestamp queries (`N_PER_CB = 10..256`, `ROUNDS = 16..24`) and `rgba16float` pixel-by-pixel parity comparisons across open deep cavern, open shallow cavern, vacuum cavern, and rock-occluded (`depth = 0.99`) scenes.

### `#5060` TBDR & Ablated Experiments (Apple Metal 3)
1. **`#5060` TBDR `depthTex` check (`x_no_vs_occ`):** Removing the coarse center `textureLoad(depthTex, centerPx, 0)` occlusion cull from `vs` and restricting `depthTex` to `GPUShaderStage.FRAGMENT` only regressed ALL 5 scenes severely (`+51.13%` at `1080p`, `+93.01%..+104.82%` open `1440p`, `+164.18%` occluded rock `0.0021 -> 0.0055 ms`), because vertex center occlusion kills hidden quads before rasterization. Kept `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT`.
2. **`shader-f16` (`v2_f16`, `v_fsf16`):** Ablated `f16` varyings and `f16` `fs` falloff in Rounds 1 & 3. Both introduced `120..2,461` HDR `gt1e3` pixel diffs (`maxAbs = 0.005859..0.007813`) without outperforming `f32`. Kept pure `f32` (`0` visual regressions on SwiftShader and Metal 3).
3. **Fragment `discard;` vs `return vec4<f32>(0.0)` (Round 4, `N_PER_CB = 256`):** Replacing `return vec4<f32>(0.0)` with `discard;` was slower on ALL 5 scenes on Apple Metal TBDR (`1440p_vacuum`: `-5.92%` vs `-7.81%`, `1440p_occluded`: `+1.63%` vs `-2.22%`, `1080p_deep`: `-1.28%` vs `-10.04%`). Kept `return vec4<f32>(0.0);`.
4. **`v_clip` (`centerClip + viewProj * vec4(worldOffset, 0.0)`):** Regressed `1080p` (`+1.91%`) and `1440p_vacuum` vs keeping `frame.viewProj * vec4<f32>(rel + worldOffset, 1.0)`. Rejected.

### Landed Optimizations
1. **Vertex `override` specialization & async slot cache (`underground-caves.wgsl`, `pass.ts`):**
   - Added `override CAVE_HAS_FUNGAL: bool = true;`, `override CAVE_HAS_MINERAL: bool = true;`, and `override CAVE_HAS_EMBER: bool = true;` to skip inactive particle classes before `h0..h5` hashes, trig drift, cylinder culls, and `depthTex` reads (dead-code eliminating the `isFungal` 3-trig block on vacuum rings and `ember` branch in shallow caves `< 26 m`).
   - `UndergroundCavesPass.init()` compiles only default active slot `7` `(1, 1, 1)`; `encode()` resolves `#specPipes[specKey]` with `0` steady-state allocations and asynchronously warms non-default combinations `(fungalOn, mineralOn, emberOn)` guarded by `#initToken`, falling back synchronously if `createRenderPipelineAsync` is absent and clearing `#specPipes` / `#specPending` / `#pipeLayout` / `#shaderModule` in `destroy()`.
2. **Packed flat varying & `vs` algebraic trims (`underground-caves.wgsl`):**
   - Packed `color: vec3<f32>` + `@interpolate(flat) shape: f32` into one `@location(1) @interpolate(flat) colorShape: vec4<f32>` varying (`4 -> 3` `VOut` locations).
   - Replaced `driftS/U/H` divisions with `invBoxXY = 1.0 / boxXY` and `invBoxZ = 1.0 / boxZ`.
   - Deferred `sqrt(dist2)` + `smoothstep` outside `[1.8 m, 0.30 * boxXY]` and `zFade` inside `0.34 * boxZ`.
   - Combined `sin(t * freq * CAVE_TWO_PI + h4 * CAVE_TWO_PI)` into `sin((t * freq + h4) * CAVE_TWO_PI)` and simplified `if (!isFungal)` crystal/ember rotation without extra `shape > 0.5` `select`s.
3. **Tests (`packages/render/src/underground-caves/pass.test.ts`):** Added unit checks pinning the overrides, flat `colorShape: vec4<f32>`, `invBoxXY`, absence of `discard;`, shallow/vacuum async specialization dedupe/switch, and `#initToken` cancellation on `destroy()`.

## Measurements (Real Apple Metal 3)

### Interleaved ABBA & `rgba16float` Parity (`origin/main` vs `HEAD`, `verify-caves-final.mjs`)
- Adapter: `apple metal-3`, `hasTs: true`, `errors: []`, `N_PER_CB = 256`, `ROUNDS = 16`.

| Scene | `v0_main` (ms) | `v0_dup` (ms) | `v_head` (ms) | `head_pct` | `bitDiffs` / `gt1e3` / `maxAbs` |
| --- | ---: | ---: | ---: | ---: | --- |
| `1440p_deep_open` | `0.00288` | `0.00274` (`-4.95%`) | `0.00271` | **`-6.05%`** | `2` / `0` / `0.000977` |
| `1440p_shallow_open` (`EMBER=0`) | `0.00221` | `0.00212` (`-3.80%`) | `0.00214` | **`-3.21%`** | `1` / `0` / `0.000122` |
| `1440p_vacuum_open` (`FUNGAL=0, EMBER=0`) | `0.00176` | `0.00179` (`+1.89%`) | `0.00165` | **`-6.39%`** (`-7.8%` vs `v0_dup`) | `1178` / `0` / `0.000122` |
| `1440p_occluded_rock` (`depth=0.99`) | `0.00106` | `0.00104` (`-1.50%`) | `0.00106` | `+0.37%` | `0` / `0` / `0` |
| `1080p_deep_open` | `0.00203` | `0.00206` (`+1.37%`) | `0.00194` | **`-4.46%`** | `0` / `0` / `0` |

### Browser Tests (`chromium-isolated` Apple Metal 3)
- `src/underground-caves/pass.browser.test.ts` (`1/1` file, `3/3` tests PASS, `257 ms` test duration, `warm frame CPU best = 0.120 ms` vs `0.5 ms` budget).

## Checks
- `npx biome check packages/render/src/underground-caves/`: PASS
- `CI=1 pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=1 src/underground-caves/`: `3/3` files, `14/14` tests PASS
- `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated --maxWorkers=1 src/underground-caves/pass.browser.test.ts`: `1/1` file, `3/3` tests PASS (`257 ms`)
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
