# 2026-12-10: Trees `shader-f16` Varying Pack (`Refs #4722` Slice 1)

> **Status: NOT MERGED.** PR `#4727` was closed after a 5 x 5 paired Apple Metal 3 bench showed no
> measurable win (Retina `gpu.prepass` -2.1%, `gpu.terrain` 0.0% resolve-normalized). The code
> described below is not on `main`; it remains on `antigravity/perf-4722-trees-f16-varyings`
> (`4f251de1c`) for reference. Same conclusion as `#4726` (groundcover).

- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity opus-5.5-high]`; switched from `gemini-4-neon-high` on a low-quota warning)
- **Branch:** `antigravity/perf-4722-trees-f16-varyings` (from `origin/main@e570e7c87`)
- **Issue:** Refs `#4722` (follow-up to `#736` Scoreboard v5: `gpu.prepass` & coalesced `gpu.terrain` at MacBook Retina `2429x1518`)

## What changed (experiment, not merged)

Tree mesh fragments are the bulk of the coalesced `gpu.terrain` color pass and a large share of
`gpu.prepass`. On Apple TBDR GPUs each fragment's interpolated varyings are stored to tile memory,
so halving their size cuts per-fragment bandwidth and interpolation work.

1. **Color pass `VOut` (`trees.wgsl`), 36 B -> 18 B per fragment under `shader-f16`:**
   - `worldNormal: tvec3`, `shadedAlbedo: tvec3`, `shadeData: tvec2` (isLeaf, backScatter),
     `@interpolate(flat) fadeCode: tf16`.
   - `clipPos` (invariant) and the hooked `camRelPos` (shadows, AO, view direction) stay `f32`.
   - Vertex narrowing goes through ordered guards (NaN/Inf-safe under Metal fast-math):
     albedo `[0, 4]` select before `tvec3(...)`; fade code `[-1, 1]` select (out-of-range -> `1.0`,
     which the dither already treats as "keep all").
   - Fragment widens explicitly (`vec3<f32>(...)`, `f32(...)`) into the unchanged f32 lighting,
     dither, shadow, and `treeHdrClamp` code.
2. **Depth prepass `TreeMeshPrepassVOut` (`pass.ts`), 20 B -> 10 B per fragment:**
   - `worldNormal: tvec3`, `prepassMeta: tvec2` (signed fade code, isLeaf).
   - `clipPos` and `prevUvNum` (motion-vector numerator) stay `f32`.
   - Normal renormalization and roughness mix now run directly on the `tf16` varyings.
3. **Aliases (`lighting.ts`):** added `tvec2` (`vec2<f16>` / `vec2<f32>`) next to `tf16` / `tvec3`.
   The f32 fallback still emits no `enable f16;` and no `f16` tokens.

The fade code is already computed in `cf16` by `cull.wgsl` on the f16 path, so narrowing the
varying loses no precision there. `f16(-w) == -f16(w)`, so outgoing/incoming dither sets stay
complementary to within one binary16 ulp at 1.0 (2^-11).

Edits are only in `packages/render/src/trees/{trees.wgsl,pass.ts,lighting.ts,pass.test.ts}` and this log.

## Tests (`packages/render/src/trees/pass.test.ts`, new, 3 tests)

- Parses the composed F16/F32 mesh shaders and asserts the packed field types, `clipPos` /
  `camRelPos` / `prevUvNum` staying `f32`, and the byte totals (color `36 -> 18`, prepass `20 -> 10`).
- Asserts the ordered narrowing guards, explicit widening at every f32 call site, no self-equality
  NaN idioms, zero bare `h`-suffix literals, and no `f16` tokens in the f32 fallback.
- Binary16 numerics: albedo/scalar error `2.441e-4` (< 1/510, half an 8-bit step), normal angular
  error after renormalization `3.742e-4 rad`, dither pair gap `2.441e-4` (<= 2^-11), exact sign symmetry.

## Off-GPU verification

- `vitest --project node --repeats 10 src/trees/pass.test.ts`: `3/3` PASS.
- `vitest --project node src/trees/`: `8/8` files, `62/62` tests PASS (`lifecycle.test.ts` `17/17` unchanged).
- `@arcward/render typecheck`: PASS. `biome check`: clean.

## `[gpu-lock]` results: correct, but **no measurable perf win** (not proposed for merge)

### Correctness (Apple Metal 3)

- Merged `origin/main` (`9e13ce390`).
- `vitest --project chromium-isolated src/trees/pass.browser.test.ts`: **`12/12` PASS**, `0` WebGPU
  validation errors. Both the F16 (`trees mesh.f16`) and F32 pipelines compile with inter-stage f16.

### Paired bench (5 x main / 5 x branch, alternating order B-A, A-B, B-A, A-B, B-A)

`pnpm bench great-forest-walk macbook-great-bare-high --headless --duration 4` with unquantized
timestamps; only the 3 shader files were swapped between runs (`git checkout origin/main -- ...`).
`0` errors in all 10 runs; settled internal resolution identical in every run
(`960x540` forest, `2429x1518` Retina), so dynamic resolution is not the source of variance.

Raw p50 medians (ms, main -> branch, branch wins / 5):

| Scene | `gpu.prepass` | `gpu.terrain` | `gpu.resolve` (untouched) | `gpu.frame` |
| --- | --- | --- | --- | --- |
| `great-forest-walk` | 1.148 -> 1.221 (+6.4%, 2/5) | 2.675 -> 2.640 (-1.3%, 4/5) | 0.296 -> 0.281 (-5.1%, 4/5) | 4.684 -> 4.383 (-6.4%, 4/5) |
| `macbook-great-bare-high` | 1.248 -> 1.461 (+17.1%, 1/5) | 2.472 -> 2.936 (+18.8%, 1/5) | 0.939 -> 1.163 (+23.9%, 1/5) | 6.856 -> 7.819 (+14.0%, 1/5) |

The untouched `gpu.resolve` swings by up to +24%, so raw deltas are dominated by GPU clock /
thermal state, not the shader change. Normalizing each run by its own `gpu.resolve`
(same pixel count, no tree work) gives per-pair deltas:

| Scene | `gpu.prepass` / resolve (pair deltas, median, wins) | `gpu.terrain` / resolve (pair deltas, median, wins) |
| --- | --- | --- |
| `great-forest-walk` | -26.4, +13.1, +43.1, -38.2, +19.6 -> **+13.1%**, 2/5 | +11.9, -8.8, -10.9, -15.5, -6.0 -> **-8.8%**, 4/5 |
| `macbook-great-bare-high` | -2.1, +1.7, -7.0, +8.1, -8.6 -> **-2.1%**, 3/5 | -1.2, +4.1, 0.0, -6.8, +4.1 -> **0.0%**, 2/5 |

### Conclusion

- **Neutral within noise.** At Retina `2429x1518` (the scene `#4722` targets) both passes are flat
  (`-2.1%` / `0.0%` normalized). On the forest scene `gpu.terrain` leans slightly better and
  `gpu.prepass` slightly worse, both with large spread.
- This matches `#4726` (groundcover): halving interpolant bytes does not translate into a measurable
  Apple TBDR win here, likely because the per-vertex narrowing and per-fragment widening into the
  f32 lighting offset the bandwidth saving, and tree fragments are not interpolant-bound.
- Caveat: per `#4730`, `gpu.prepass` currently also includes scatter/cull/bake compute work, so
  prepass deltas are not cleanly attributable until `#4737` lands.
- **Recommendation:** do not merge as a perf change. Keep this log (docs-only) so the experiment is
  not repeated, or re-measure once after `#4737` fixes prepass timer attribution.
