# 2026-12-13 — Perf: Apple Metal 3 `gpu.prepass` & `gpu.terrain` Hill-Climb (#5834)

**Owner:** `[antigravity gemini-4-neon-high]`
**Issue:** #5834
**Pull Request:** #5835

## Scope

Strictly scoped to `packages/render/src/terrain/**` (excluding WASM modules owned by #5830), `packages/render/src/prepass/**`, and this work log.

## Summary of Changes (Batch 5 — Staged for Final Metal 3 `ABBAABBA` + Visual Golden Gate)

1. **Post-Transform Vertex Cache Blocking (`packages/render/src/terrain/mesh.ts`):**
   - Reordered both fine (`65x65`) and coarse (`33x33`) terrain grid surface triangles into 8-quad-wide vertical strips (9 vertices per strip row). On a modelled 32-entry FIFO post-transform cache this cuts misses from `~1.01` to `< 0.60` per triangle (`mesh.test.ts`). The triangles and their winding are unchanged, only their order, so the rendered image is unaffected. `WaterPass` reuses the same builders and gets the same ordering.
   - Lowered `COARSE_MESH_MIN_LEVEL_HIGH` from `4` to `3` (`512 m` edge tiles at `>= ~1 km` distance switch from `8,704` to `2,304` triangles/tile in both `prepass` and `terrain`, with zero extra pipeline buckets).

2. **Lean TBDR Prepass Entry Points & Extracted `prepass.wgsl` (`packages/render/src/terrain/prepass.wgsl`, `pass.ts`, `spec-constants.ts`):**
   - Extracted terrain prepass WGSL into `packages/render/src/terrain/prepass.wgsl` (`352` LOC, reducing `pass.ts` from `3,863` to `3,515` LOC).
   - Added lean common-case prepass entry points (`vsPrepassLean`/`fsPrepassLean` and `vsPrepassFarLean`/`fsPrepassFarLean`) used whenever `!hasCutout && !hasDigCutout && !rimFace`, shrinking TBDR Parameter Buffer vertex outputs from `92 B -> 52 B` (near) and `44 B -> 20 B` (far) while preserving full `vsPrepass`/`fsPrepass` and `vsPrepassFar`/`fsPrepassFar` paths for Option B window cutouts, 3D digging cutouts (#5785), and rim edges.
   - Pre-scaled previous-frame screen UV clip coordinates (`prevUvClip: vec3<f32>`) and moved octahedral cylinder-up encoding (`cylOct`) to the vertex stage on far prepass tiles.
   - Removed redundant parent `slopeTex` morph tap in `!surfacesOn` prepass (half-res GTAO and `< 45 m` contact-shadow bias do not require morph-blended parent slopes).

3. **Terrain Surface & Bucket Optimizations (`terrain-material.wgsl`, `surface-helpers.wgsl`, `terrain.wgsl`, `materials/library.ts`, `pass.ts`, `spec-constants.ts`):**
   - **`tapB` height-blend early-skip (`TER_MAX_2_LAYERS`):** Since `tapB.height <= 1.0` bounds `scB <= bB * 2.0`, whenever `bB * 2.0 <= scA - c` the height blend forces `rawWB == 0.0` for every possible `tapB` sample, leaving only the residual `wB = bB / bSum * (1 - detailVis)`. When that residual is also `<= 0.03`, `tapB` is replaced by the layer means (its expected value, identical to the existing `vB <= 0.025` empty tap) and its texture fetches are skipped. Not bit-exact: the error is bounded by a `<= 3%` blend weight, and it goes to zero inside the fine band where `detailVis = 1`.
   - **Secondary layer macro skip + tighter macro blend:** `tapA` retains full fine + HR + rotated macro anti-tiling, while `tapB` retains fine + HR without a redundant 3rd rotated macro normal fetch; `macroBlend` ramps over `18..54 m` (was `8..42 m`) and `macroFade` tapers over `60..220 m` (was `80..360 m`).
   - **Direct `>= 228 m` promotion to `fsSurfacesFar`:** Aligned `SURFACES_FAR_MIN_RADIUS_M = 228` with `PREPASS_NEAR_RADIUS_M`, routing all `>= 228 m` tiles straight to zero-surface-texture `fsSurfacesFar` while keeping `BUCKET_COUNT = 8` for `terrain-clipmap` compatibility (0 runtime `MID` draws).
   - **Dry-bucket 1-tap `materialTex` (`TER_HAS_MAT_FOOTPRINT` gated on `hasWater`), planar snow sampling, `maxAnisotropy: 4`, `TER_HAS_SEASON`, `TER_HAS_WATER` wet-shore guard, `TER_HAS_RIM_FACE` vertex/prepass gating, C1 Hermite `surfaceNoiseGradH`/`ValH` + `surfaceHash4H`, `d < 4800 m` far crag gradient fade, and `enabledMix < 0.999` redundant-normalize skip.**

## Interleaved Apple Metal 3 Experiments (`apple · metal-3`, `isSoftwareAdapter: false`, unquantized timestamps, `2429x1518`)

### Interim / Rejected Experiments (Baseline `75f89b02b`)

| Experiment | Summary | Result on `apple · metal-3` (`ABBAABBA`, `2429x1518`) | Decision |
| --- | --- | --- | --- |
| **Batch 1 (`adc2ce18a`)** | `BUCKET_COUNT = 11` (3 extra distant/horizon far buckets) + `TER_HAS_SEASON` + `prevUvClip`/`cylOct` + `surfaceHash4H` | Raw `-4.7%..-19.1%`, but DVFS-normalized (`metric / gpu.resolve`) only `-1.3%..-2.1%` (`revert-neutral`, overlapping IQRs) and `+0.3%..+7.4%` on `prepass` due to extra bucket splits | **Reverted** `BUCKET_COUNT = 11` extra buckets |
| **Batch 2 (uncommitted)** | Batch 1 (`BUCKET_COUNT = 11`) + `COARSE_MESH_MIN_LEVEL_HIGH = 3` + `maxAnisotropy: 4` + C1 Hermite | Regressed (`+2.3%..+3.4%` DVFS-normalized on `into-the-ground` and `great-bare`) with `BUCKET_COUNT = 11` pipeline fragmentation | **Reverted** `BUCKET_COUNT = 11` |
| **Batch 4 (uncommitted)** | Reverted `BUCKET_COUNT = 8`, added lean prepass entry points (`vsPrepassLean`/`vsPrepassFarLean`), `SURFACES_FAR_MIN_RADIUS_M = 228`, `tapB` macro skip, dry `TER_HAS_MAT_FOOTPRINT = 0`, planar snow | Raw `great-bare`: `prepass 1.042 -> 0.901 ms (-13.6%)`, `terrain 2.304 -> 1.987 ms (-13.8%)`, `frame 6.819 -> 5.845 ms (-14.3%)`; `coastal`: `prepass 0.955 -> 0.903 ms (-5.5%)`, `terrain 3.462 -> 3.370 ms (-2.6%)`; `into-the-ground`: `terrain 3.123 -> 3.079 ms (-1.4%)`. Clock-matched `A8/B7` (`res ~0.87 ms`) showed `-7.3%` `great-bare` `terrain`, but P-state swings across cold browser launches (`res 0.865..1.469 ms`) overlapped IQRs | **Superseded** by Batch 5 (adds PTVC 8-wide strip blocking + exact `tapB` height-blend early-skip + isolated `COARSE_MESH_MIN_LEVEL_HIGH = 3`) |

### Final Batch 5 Metal 3 `ABBAABBA` & Visual Golden Parity

Pending final `[chromium-slot]` run once `main-red` clears (will populate exact `ABBAABBA` medians, IQRs, DVFS-normalized deltas, and `1920x1080` golden pixel diffs on `ref-from-the-ridge`, `ref-into-the-ground`, and `ref-high-day`).

## Verification

- Off-GPU strict check (Batch 5): pending below.
- Real Metal 3 Chromium browser tests & `1920x1080` visual golden parity: pending next `[chromium-slot]` window.
