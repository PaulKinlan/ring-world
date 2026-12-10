# Session Log: Metal 3 X-Ray & Optimization — CloudGlories, MigrationFlocks, OrbitalRelays, UndergroundCaves (Refs #736, #2280)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/perf-736-render-glories-flocks-relays-caves-metal3`
- **Owned Files Modified:**
  - `packages/render/src/cloud-glories/{cloud-glories.wgsl,pass.ts,pass.test.ts}`
  - `packages/render/src/orbital-relays/{orbital-relays.wgsl,pass.ts,pass.test.ts}`
  - `docs/log/2026-12-09-perf-736-render-glories-flocks-relays-caves-metal3.md`
- **Untouched Pareto Passes (`0` churn):** `packages/render/src/migration-flocks/*`, `packages/render/src/underground-caves/*`

## Summary of Kept Wins (`>= 5%` Apple Metal 3 ABBA, `>= 99.99% <= 1e-3`, `0` NaNs)

1. **`CloudGloriesPass` (`packages/render/src/cloud-glories/{cloud-glories.wgsl,pass.ts,pass.test.ts}`):**
   - Replaced fullscreen `draw(3, 1)` triangle with a closed-form scalar 2-halfplane (`ray.z <= 0.04`, `dot(ray, antiDir) >= 0.66`) conservative NDC bounding quad `draw(6, 1)` (`w = 1.0`, `cgIncludeBoundPt`) with zero arrays and zero loops.
   - Added `override CG_EARLY_Z: bool = false;` and specialized `#readOnlyDepthPipeline` (`depthCompare: 'less'`, `pos.z = 1e-6`, `constants: { CG_EARLY_Z: 1 }`) sequentially in `pass.ts` with synchronous `createRenderPipeline` fallback and init-token abort checks, preserving the standalone depthless `textureLoad(depthTex)` gate when `CG_EARLY_Z == false`.
   - Replaced all `discard;` branches with `return vec4<f32>(0.0);` matching `(one, one)` / `(zero, one)` additive blending, hoisted `antiDir`/`tanU`/`tanV` and precomputed `rawRay` into `vsMain`, and gated the 7 diffraction aureole + primary/secondary glory bells behind `cosAnti > 0.90` (`<= 0.00003` outside) while keeping outer fogbow evaluation unconditional and preserving pure-`f32` fallback alongside `shader-f16`.
2. **`OrbitalRelaysPass` (`packages/render/src/orbital-relays/{orbital-relays.wgsl,pass.ts,pass.test.ts}`):**
   - Added a closed-form scalar 2-strip conservative NDC bounding quad `draw(6, 1, 0, 0)` (`minZ..maxZ` elevation band and `|laneY| <= 0.266 * lMax` corridor) via `or_include_bound_pt` / `or_include_line_box` with zero fixed-size array arguments or array pointers (`MTLCompiler #165` clean).
   - Added `override OR_EARLY_Z: bool = false;` and specialized `#readOnlyDepthPipeline` (`depthCompare: 'equal'`, `pos.z = 0.0`, `constants: { OR_EARLY_Z: 1 }`) matching reversed-Z open sky (`0.0`) on shared read-only depth, with synchronous `createRenderPipeline` fallback while keeping `bandIdx < laneIdx < winIdx < depthIdx` invariant ordering intact.
   - Added early corridor deadzone skip (`laneY > 0.245 || laneY < -0.265`) strictly before Option B window evaluation, hoisted `rawRay` and `starTint` into `vs_main`, moved wake math inside the active `(0.0, 0.24)` phase branch, and packed `eval_relay_track` temporaries via `or_f` / `or_vec3` while preserving pure-`f32` fallback.

## Empirically Excluded Passes (`0` File Churn, `< 5%` on Apple Metal 3)

- **`MigrationFlocksPass`:** Candidate `MF_R3` (VS flap trig precompute, `distFade <= 0.005` cull, zero-`discard`, CPU-normalized `sunDir`) hit `100.00000%` bit-exact (`maxAbs = 0`) parity, but Metal 3 gains at `0.0095–0.045 ms` were below the `5%` bar across targets (`1440p_large96 f16 -5.79%` p10 / `-5.43%` paired, `f32 -3.32%` p10; `1080p_large96 f16 +7.32%` p10 / `-3.47%` paired, `f32 -5.36%` p10 / `-2.57%` paired). Left untouched (`0` churn).
- **`UndergroundCavesPass`:** Already `0.0031–0.0067 ms` (`3.1–6.7 us`) with prior VS coarse depth cull; coalescing into `hasReadOnlyDepth: true` regressed `+18.78%` (`1440p`, `0.2095 -> 0.2488 ms`) and `+3.78%` (`1080p`) due to `depth32float` tile attachment traffic for 320 small billboards. Left untouched (`0` churn).

## Hardware Apple Metal 3 Measurements (`verify-live-4p-final.json` vs `origin/main`)

`Chromium --use-angle=metal`, `hasF16 = true`, `gpuErrors = []`, `K = 16`, `12` interleaved ABBA rounds, `rgba16float` parity `<= 1e-3`, `0` NaNs:

| Pass | Scene & Path | Baseline p10 (ms) | Optimized p10 (ms) | p10 Delta | Paired Med Delta | Parity `<= 1e-3` | Max Abs Diff | `gt1e3` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `CloudGloriesPass` | `1440p_halfSky` (`f16`) | `0.2030` | `0.1041` | **`-48.71%`** | `-48.70%` | `99.99955%` | `0.001000` | `67` |
| `CloudGloriesPass` | `1440p_halfSky` (`f32`) | `0.2080` | `0.1054` | **`-49.34%`** | `-49.50%` | `100.00000%` | `0.000488` | `0` |
| `CloudGloriesPass` | `1440p_fullDeck` (`f16`) | `0.2074` | `0.1677` | **`-19.13%`** | `-19.25%` | `99.99932%` | `0.004349` | `100` |
| `CloudGloriesPass` | `1440p_fullDeck` (`f32`) | `0.2134` | `0.1699` | **`-20.41%`** | `-20.42%` | `99.99994%` | `0.004349` | `9` |
| `CloudGloriesPass` | `1440p_glancing` (`f16`) | `0.2002` | `0.0869` | **`-56.62%`** | `-56.72%` | `99.99962%` | `0.001000` | `56` |
| `CloudGloriesPass` | `1440p_optB` (`f16`, bands=3) | `0.2547` | `0.1813` | **`-28.81%`** | `-29.00%` | `99.99936%` | `0.004349` | `94` |
| `CloudGloriesPass` | `1080p_halfSky` (`f16`) | `0.1143` | `0.0589` | **`-48.47%`** | `-48.38%` | `99.99946%` | `0.001000` | `45` |
| `CloudGloriesPass` | `1080p_halfSky` (`f32`) | `0.1177` | `0.0617` | **`-47.54%`** | `-47.79%` | `100.00000%` | `0.000488` | `0` |
| `OrbitalRelaysPass` | `1440p_halfSky` (`f16`) | `0.1545` | `0.0595` | **`-61.50%`** | `-62.65%` | `100.00000%` | `0.000977` | `0` |
| `OrbitalRelaysPass` | `1440p_halfSky` (`f32`) | `0.1113` | `0.0431` | **`-61.22%`** | `-59.40%` | `100.00000%` | `0.000244` | `0` |
| `OrbitalRelaysPass` | `1440p_optB` (`f16`, bands=3) | `0.1006` | `0.0313` | **`-68.86%`** | `-69.06%` | `100.00000%` | `0.000244` | `0` |
| `OrbitalRelaysPass` | `1440p_groundView` (`f16`) | `0.1115` | `0.0125` | **`-88.78%`** | `-90.58%` | `100.00000%` | `0.000000` | `0` |
| `OrbitalRelaysPass` | `1080p_halfSky` (`f16`) | `0.0514` | `0.0223` | **`-56.66%`** | `-56.44%` | `100.00000%` | `0.000977` | `0` |
| `OrbitalRelaysPass` | `1080p_halfSky` (`f32`) | `0.0890` | `0.0405` | **`-54.44%`** | `-53.17%` | `100.00000%` | `0.000488` | `0` |

## Verification

- **Live Metal 3 + Sequential Browser Suites (after final `.wgsl` edit):**
  - `verify-live-4p.mjs` (`hasF16 = true`, `gpuErrors = []`)
  - `chromium-isolated --no-file-parallelism`:
    - `src/orbital-relays/pass.browser.test.ts` (`1/1` PASS, `sw=false`)
    - `src/cloud-glories/pass.browser.test.ts` (`2/2` PASS, `f16=true`, `sw=false`)
    - `src/migration-flocks/pass.browser.test.ts` (`2/2` PASS, `f16=true`, `sw=false`)
    - `src/underground-caves/pass.browser.test.ts` (`3/3` PASS)
    - `src/wgsl/wgsl-compile.browser.test.ts` (`1/1` PASS)
- **Post-Rebase Verification (`origin/main` `d8cd9d026`):**
  - `biome check --vcs-enabled=false` on the `4` touched `.ts` files: `Checked 4 files in 78ms. No fixes applied.`
  - `tsc -p packages/render/tsconfig.json --noEmit`: `exit 0`
  - Targeted `vitest run --project node` (`cloud-glories`, `orbital-relays`, `migration-flocks`, `underground-caves`): `4/4` files, `22/22` tests PASS (`8.24s`)
  - Full `@arcward/render` `vitest run --project node`: `277/277` files, `1744/1744` tests PASS (`41.50s`)
  - `node --experimental-strip-types tools/check/src/cli.ts`: `17/17` checks PASS
  - `@arcward/web` Vite production build: `2046` modules transformed, built in `1.29s`
- **Post-Log Checks:** `tools/check` (`17/17`), `git merge-tree --write-tree origin/main HEAD`, `#8544` IP scan, `biome`, `tsc`, and targeted `vitest --project node` re-run after committing the log.
