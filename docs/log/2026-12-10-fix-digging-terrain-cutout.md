# Session Log: 2026-12-10 — Fix Digging Visual Crater Visibility (`TerrainPass` Cutout Seam & `DiggingPass` Lighting Parity)

- **Tool / Model:** Antigravity (`gemini-4-neon`, swarm worker `@waterfalls`)
- **Branch:** `antigravity/fix-digging-terrain-cutout`
- **Scope (`owns`):** `packages/render/src/terrain/**`, `packages/render/src/digging/**`, `docs/log/2026-12-10-fix-digging-terrain-cutout.md`.

## 1. Root Causes Fixed

1. **`TerrainPass` occluded 100% of carved craters (`packages/render/src/terrain/pass.ts`, `terrain.wgsl`):**
   - `TerrainPass` (`order = 200`) rendered the unmodified solid heightfield into the reverse-Z depth buffer (`depthCompare: 'greater'`) right over edited chunks, while `DiggingPass` (`order = 205`) rendered the carved Surface Nets crater underneath it — so carved depressions were completely hidden behind the untouched grass/terrain lid.
2. **Surface Nets dual-grid horizontal offset (`-0.5 m`) & cross-chunk seam continuity:**
   - Naive Surface Nets (`packages/render/src/digging/surface-nets.ts`) places outer dual vertices for a padded chunk (`size = 18, pad = 1, voxelSizeM = 1, span = 16`) at `[-0.5, spanM - 0.5]` (`[-0.5, 15.5]`). Cutting `[0, 16]` would leave a `0.5 m` open slit along `+s`/`+u`, and naively insetting shared boundaries between adjacent edited chunks would leave a floating grass wall across cross-chunk craters.
   - `TerrainPass.#uploadDigCutouts` maps each chunk to its exact dual footprint `[ds - halfShift, ds - halfShift + spanM] × [du - halfShift, du - halfShift + spanM]`, deduplicates vertically stacked chunks `(cs, cu, ch = 0..N)`, applies `0.05 m` inward inset strictly on non-adjacent outer boundaries (eliminating hairline cracks on flat and sloped terrain), and uses `0` inset on shared edges between adjacent active chunks (eliminating any seam strip across 2×2 / multi-chunk craters).
3. **2.2× sun diffuse brightness mismatch at chunk perimeter (`packages/render/src/digging/digging.wgsl`):**
   - Visual inspection on real Apple Metal 3 immediately revealed that `DiggingPass` used `1.0×` sun diffuse irradiance without `TerrainPass`'s bright-albedo trim (`2.2×` diffuse + `smoothstep(0.28, 0.52, luma)` trim), making the untouched 16×16 m grass border of every edited chunk appear visibly darker than surrounding `TerrainPass` grass.
   - Matched `digging.wgsl`'s sun diffuse gain (`2.2` on terrain materials, `1.1` on dark machined foundation) and bright-albedo trim to `TerrainPass` so untouched chunk rims blend seamlessly into surrounding terrain.

## 2. Implementation Details

- **Zero-`@arcward/core` shared interface (`packages/render/src/terrain/pass.ts`):**
  - Exported `TerrainDigCutoutRect { readonly key: string; readonly origin: RingPos; readonly spanM: number; }` and `MAX_TERRAIN_DIG_CUTOUTS = 256`.
  - Added `TerrainPass.setDigCutouts(rects: readonly TerrainDigCutoutRect[]): void` and `get digCutoutCount(): number`.
  - Resets cleanly on `setRing()` (ring key change) and `destroy()`.
  - Computes camera-relative `[dsMin, duMin, dsMax, duMax]` in float64 via `deltaPosS` (with `deltaAlong` overflow fallback for 100,000 km Great rings), selects the nearest 256 footprints if exceeded, and packs a union bounding box `bounds: vec4<f32>` ahead of `rects: array<vec4<f32>, 256>` in `@group(0) @binding(7)` (`DigCutoutBuffer`, 4,128 bytes uniform buffer) for 1-check fast-reject on 99%+ of pixels outside active dig zones.
- **Zero-overhead Metal 3 TBDR specialization (`TER_HAS_DIG_CUTOUT`):**
  - Added compile-time specialization override `TER_HAS_DIG_CUTOUT: bool = true` in `terrain.wgsl`, specialized to `0` across all 5 fragment entry points (`fsM1`, `fs`, `fsSurfacesFar`, `fsPrepass`, `fsPrepassFar`) whenever `digCutoutCount === 0` — ensuring `0.000 ms` overhead, zero `discard;`, hardware Early-Z preservation, and zero per-frame uniform buffer uploads on bare `/` and untouched rings.
  - Added `@location(7) digSU: vec2<f32>` (`VOut`), `@location(8) digSU: vec2<f32>` (`PrepassVOut`), and `@location(2) digSU: vec2<f32>` (`PrepassFarVOut`) carrying exact tangent `(ds, du)` (exact even on small curved O'Neill cylinders, and dead-code-eliminated by Metal 3 when `TER_HAS_DIG_CUTOUT = 0`).
  - Placed `if (TER_HAS_DIG_CUTOUT && isInDigCutout(in.digSU)) { discard; }` strictly after all uniform-control-flow derivatives (`dpdx`/`dpdy`/`fwidth`) across all 5 fragment stages.

## 3. Verification

- **Visual verification on real Apple Metal 3:** Captured and inspected before/after screenshots across flat ground, 25° sloped hillside, and 2×2 4-way cross-chunk craters — confirmed deep recessed rock-stratified craters, seamless brightness match along the 16×16 m border, zero cracks on flat/sloped edges, and zero floating grass strips across shared chunk seams.
- **Added unit tests (`packages/render/src/terrain/pass-lifecycle.test.ts`):** Verifies `TER_HAS_DIG_CUTOUT` specialization (`0` when empty, `1` when active), 0-byte steady-state uploads, vertical stack deduplication, 256 nearest-first capping, shared-seam zero-inset vs outer `0.05 m` inset, and `setRing`/`destroy` resets.
- **Added real Apple Metal 3 browser integration test (`packages/render/src/digging/pass.browser.test.ts`):** Mounts `PrepassPass` + `TerrainPass` + `DiggingPass` in the same `Renderer`, verifies BEFORE dig (untouched grass), AFTER dig single chunk (unmistakable exposed rock crater), 2×2 cross-chunk crater across the 4-way seam (zero uncut grass strip), and bit-exact 0-diff restoration when cleared (`TER_HAS_DIG_CUTOUT = 0`).
- **Full verification run on final commit:** `tools/check` 17/17 PASS, `biome check` 0 issues, `tsc` (`render` + `web`) 0 errors, `vite build apps/web` PASS, `@arcward/render` Node + full Apple Metal 3 Browser suites PASS, `@arcward/web` Node suite PASS.
