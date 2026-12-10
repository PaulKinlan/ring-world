# 2026-12-10: Trees `shader-f16` Varying Pack (`Refs #4722` Slice 1)

- **Tool / Model:** Antigravity (`@ui-craft`, `[antigravity opus-5.5-high]`; switched from `gemini-4-neon-high` on a low-quota warning)
- **Branch:** `antigravity/perf-4722-trees-f16-varyings` (from `origin/main@e570e7c87`)
- **Issue:** Refs `#4722` (follow-up to `#736` Scoreboard v5: `gpu.prepass` & coalesced `gpu.terrain` at MacBook Retina `2429x1518`)

## What changed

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

## Pending `[gpu-lock]`

- Merge latest `origin/main`; run `trees/pass.browser.test.ts` on real Metal 3 (both F16 and F32
  pipelines must compile with 0 WebGPU validation errors, since inter-stage f16 is new for this pass).
- Paired ABA `pnpm bench` (`after -> before [origin/main] -> after`) on `great-forest-walk` and
  `macbook-great-bare-high`, recording `gpu.prepass` and `gpu.terrain` p50/p95.
- Full `pnpm install --frozen-lockfile --prefer-offline && pnpm check`.
