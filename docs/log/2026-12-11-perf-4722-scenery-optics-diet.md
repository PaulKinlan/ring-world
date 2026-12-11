# Default-Scenery Optics & Valley-Mist GPU Diet (`Refs #4722`)

- **Date:** 2026-12-11
- **Tool / Model:** Antigravity (`@render-post`, `[antigravity auto]`)
- **Branch:** `antigravity/perf-4722-scenery-optics-diet` (cleanly off post-`PR #5108` `origin/main`)
- **Issue:** Refs `#4722` (Push MacBook Retina `2429x1518 high` GPU frame `< 6.0 ms` with full default scenery ON)

---

## 1. Profiling & Root Cause

With `PR #5026`, `PR #5051`, and `PR #5108` (`terrain-frag-diet`, sub-3ms `gpu.terrain`) landed on `main`, a read-only Apple Metal 3 `?flags=no-<scenery>` bucket and per-pass isolation probe on `macbook-into-the-ground-high` pinpointed the exact remaining default-scenery cost inside `gpu.water` (`sharedColorPass`):

| Probe Variant (`macbook-into-the-ground-high`) | `gpu.water` p50 (ms) | Delta vs matched baseline |
| --- | ---: | ---: |
| Default scenery baseline (`base1` / `base2` avg) | `0.840` | `0.000` |
| `?flags=no-scenery` | `0.502` | `-0.338` |
| **`?flags=no-sky-rainbow`** | **`0.710`** | **`-0.130 ms`** |
| **`?flags=no-valley-mist`** | **`0.736`** | **`-0.104 ms`** |
| `?flags=no-fog-bow` | `0.812` | `~0.000` (already uses 48-quad annular ring + pre-depth angular cull) |
| `?flags=no-parhelic-circle` | `0.868` | `~0.000` (already uses tight horizontal ribbon + `PC_HW_DEPTH`) |

Why `sky-rainbow` cost `0.130 ms` while sibling `fog-bow` cost `~0.000 ms`:
1. `sky-rainbow` drew a single solid bounding triangle (`draw(3)`) spanning the entire `55.5 deg` disk (outer corners, central `< 24 deg` zero-emission hole, and underground `< -0.30` half), touching `~2.6M` fragments on `2429x1518`.
2. `sky-rainbow.wgsl:fs` called `textureLoad(depthTex, px, 0)` **before** evaluating `horizonVis <= 0.002` and `cosAnti < SR_OUTER_COS_MIN`, issuing millions of wasted `depth32float` fetches.
3. `sky-rainbow.wgsl:fs` unconditionally evaluated `acos(cosAnti)` and all 8 primary/secondary Gaussian `exp2` terms even inside the `< 37.5 deg` inner disc and Alexander's dark band (`44.5..47.5 deg`, `< 1e-6` Gaussian tail).

And in `valley-mist.wgsl`, every terrain pixel executed 8 scalar `vmHashFinalize` calls across 2 octaves, a 3-component vector division `clipPos.xyz / clipPos.w`, and an unconditional `exp2` even on sea/low-basin pixels where `h1 == 0.0`.

---

## 2. Changes (`4` code/test files strictly inside `packages/render/src/{sky-rainbow,valley-mist}/`)

1. **`packages/render/src/sky-rainbow/sky-rainbow.wgsl` + `pass.ts` + `pass.test.ts`:**
   - Replaced the solid `draw(3)` bounding triangle with a tight 48-quad 3D anti-solar annular ring mesh (`SKY_RAINBOW_RING_VERTS = 288`, padded `[22.8 deg, 56.4 deg]` safely enclosing `[24.0 deg, 55.5 deg]` across 48-gon chord sag), matching `fog-bow.wgsl`'s proven geometry and `SR_HW_DEPTH` (`zClip = zBound * vFwd`) depth bound.
   - Added exact per-quad VS culling dropping quads strictly below the horizon (`maxZ < -0.315 < -0.30` cutoff) or strictly behind the camera (`maxFwd <= 0.0`), and hoisted `sunTint` / `safeCap` sanitization to `@interpolate(flat)` varyings.
   - Reordered `fs` so `horizonVis <= 0.002`, outer/inner cone bounds (`SR_OUTER_COS_MIN`, `SR_INNER_COS_MAX`), and Alexander's dark band (`SR_DARK_HI_COS..SR_DARK_LO_COS`) exit **before** `textureLoad(depthTex, px, 0)`.
   - Split the fragment Gaussian evaluator by angular band (`innerBright`-only `< 37.5 deg`, primary+supernumerary `[37.5, 44.5] deg`, secondary+outerVeil `[47.5, 55.5] deg`), halving Gaussian `exp2` ALU on active pixels.
   - Updated unit tests in `sky-rainbow/pass.test.ts` for `288`-vertex draws and pre-depth angular early-out ordering.
2. **`packages/render/src/valley-mist/valley-mist.wgsl`:**
   - Vectorized `vmVnoise2`'s 4-corner integer hash into SIMD `vec4<u32>` (`0-ULP` bit-identical to 4 scalar `vmHashFinalize` calls).
   - Replaced `clipPos.xyz / clipPos.w` with `clipPos.xyz * (1.0 / clipPos.w)` and bypassed `exp2` when `h1 <= 0.0` (`exp1 = 1.0`).

### Rejected Experiment (Not Kept)
- **`sun-glitter` pre-slope Cauchy-Schwarz bound + VS flat varyings:** Tested in an initial 8-run Metal 3 `ABBAABBA` (`macbook-great-bare-high` `gpu.water 0.958 -> 0.988 ms`, `+0.029 ms`, `0/4` pairs) because noon ocean pixels mostly fell through the bound and paid both the extra `sqrt + exp2` check and two extra varyings. Reverted cleanly before final verification.

---

## 3. Balanced Apple Metal 3 `ABBAABBA` Measurements & Visual Parity

Measured on `darwin-arm64`, Headless Chrome for Testing (`apple · metal-3`, `isSoftwareAdapter: false`, unquantized timestamps `--enable-dawn-features=disable_timestamp_query_quantization`, `0` GPU errors across all 38 runs). Isolated prebundled builds (`A = origin/main @ ec09eb303` post-`PR #5108`, `B = branch @ 37823aec0`) alternated in balanced `ABBAABBA` (`4 A + 4 B`, full default scenery, `durationS: 3`):

| Scene (`2880x1800 -> 2429x1518 high`) | Baseline A `gpu.water` (med ms) | Branch B `gpu.water` (med ms) | `gpu.water` Delta (`pairedMed`) | `gpu.frame` (A -> B, best B) | `gpu.resolve` clock check (A -> B) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `macbook-into-the-ground-high` | `0.747` | **`0.669`** | **`-0.078 ms` (`-10.4%`)** (`-0.079 ms`, 3/4 pairs; 4/4 in Run 1) | `6.324 -> 6.293` (**`-0.031 ms`**, 3/4 pairs, `6.265` best) | `0.726 -> 0.723` (`-0.4%`) |
| `macbook-coastal-high` | `0.647` | **`0.541`** | `-0.106 ms` (`-0.104 ms`) | `5.951 -> 5.979` (`5.929` best) | `0.828 -> 0.826` (`-0.2%`) |
| `macbook-great-bare-high` | `0.976` | `0.993` | `+0.016 ms` (noise; neither pass draws) | `5.059 -> 5.117` | `0.758 -> 0.781` (`+3.0%` thermal) |

### `7/7` Direct `1920x1080` Metal 3 A vs B Visual Parity (`apple · metal-3`, `0` errors)

Direct pixel comparison (`channelThreshold = 16`, `maxDiffRatio = 0.025`, `2,073,600` pixels/view):

- `ref-first-light`: **PASS `0.0000%`** (`maxCh = 3`)
- `ref-from-the-ridge`: **PASS `0.0000%`** (`maxCh = 1`)
- `ref-high-day`: **PASS `0.2583%`** (dynamic clouds/TAA)
- `ref-into-the-ground`: **PASS `0.0819%`** (both `sky-rainbow` and `valley-mist` active)
- `ref-into-the-star`: **PASS `0.0002%`**
- `ref-long-dusk`: **PASS `0.0000%`** (`maxCh = 5`, peak `valley-mist` twilight)
- `ref-under-the-plate`: **PASS `0.5045%`** (dynamic clouds/TAA)

---

## 4. Verification

### Off-GPU Checks (Draft / Part-1 Audit)
- `pnpm exec biome check packages/render/src/sky-rainbow/pass.ts packages/render/src/sky-rainbow/pass.test.ts`: **PASS (`0` warnings)**.
- `pnpm --filter @arcward/render exec tsc --noEmit`: **PASS (`0` errors)**.
- `pnpm --filter @arcward/render exec vitest run --project node src/device/pipeline-constants.test.ts src/sky-rainbow/ src/valley-mist/`: **`4/4` files, `19/19` tests PASS** (incl. `#5074` strict stage override guard `2/2` PASS).
- `pnpm check --browser=none`: **PASS** (recorded on commit; full uncached Metal 3 Chromium `pnpm check` queued for `[chromium-slot]`).

## Chromium check (chromium-slot turn)

Merged origin/main `2c421fd56`. Targeted Chromium: `src/sky-rainbow/` + `src/valley-mist/` 2 files / 3 tests passed. Full `pnpm check` passed on the merge commit in 70 s (render browser 187 files / 551 tests passed, 1 skipped).
