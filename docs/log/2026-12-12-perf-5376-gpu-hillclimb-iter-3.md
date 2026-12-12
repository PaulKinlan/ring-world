# 2026-12-12 — Track B GPU Auto-Research Hill-Climb Iteration #3 (`shadows/**`)

- **Issues:** `Refs #5376`, `Refs #4722`
- **Branch:** `antigravity/perf-5376-gpu-hillclimb-iter-3`
- **Owned Scope:** Strictly `packages/render/src/shadows/**` + this log file.
- **Target Metrics (Metal 3 M3 Max Design 64 `ABBAABBA`):**
  - Primary consumer passes calling `shadowAt` / `shadowAtFar`: `gpu.terrain`, `gpu.trees`, `gpu.groundcover` (`>45%` of total Retina GPU frame time)
  - Producer passes: `gpu.shadows`, `gpu.contact-shadows`
  - Frame totals: `gpu.frame` (plus DVFS-normalized `/ gpu.resolve`) across `macbook-into-the-ground-high`, `macbook-coastal-high`, `macbook-great-bare-high`.

## Pass Selection Audit (Off-GPU)

| Candidate Package Scope | Baseline Profile / Opportunity | Decision |
| --- | --- | --- |
| `packages/render/src/prepass/**` | Thin `299`-line prepass coordinator/depth+NR G-buffer wrapper (`~0.3 ms`); most mesh passes draw directly | Skip (low ROI) |
| `packages/render/src/clouds/**` | `pass.ts` at frozen `3448/3448` god-file cap; already hyper-optimized in `#5293` (`~0.25-0.36 ms`) | Skip (frozen cap + low ceiling) |
| **`packages/render/src/shadows/**`** | **`shadow-sample.wgsl` (`shadowAt`/`shadowAtFar`) runs across EVERY Retina pixel of `gpu.terrain`, `gpu.trees`, and `gpu.groundcover` (~10-15M invocations/frame), plus `gpu.shadows` & `gpu.contact-shadows`.** Uncached per-pixel `inverseSqrt` normal-bias computation, redundant empty interior cascade `textureGatherCompare` fetches, per-pixel heightfield divisions (`(xy - lv.xy) / lv.z`, `0.5 / texels`, `(x*u)/(2+...)`), and full `vec4` cloud/cascade matrix multiplies. | **Selected (Highest ROI)** |

## Hypotheses Tested

### H1 (`cascade-part.ts` + `layout.ts` + `shadow-sample.wgsl`): CPU Precomputed `cascadeNormalBias`, Empty-Cascade `-1` Bypass & Affine Projections
- Expanded `ShadowUniforms` (`112 -> 128` floats / `448 -> 512` B, keeping offsets `0..111` unchanged and `computeCascades` untouched at `[0..72)`):
  - `cascadeNormalBias: vec4<f32>` (offset `112`): `CascadeShadowPart` writes `Math.fround(0.65 * frame.texelM[c])` for cascades with active casters and `-1` when `(combinedMask & (1 << c)) === 0` (`i < activeCount` interior empty cascades).
- In `shadowCascadeOne` & `shadowCascadeOneFast`:
  - Returns `1.0` immediately when `cascadeNormalBias[c] < -0.5` — skipping matrix transform and `4x textureGatherCompare` / `textureSampleCompareLevel` on empty interior cascades.
  - Eliminates per-pixel `dot(r0, r0)` + `inverseSqrt(...)` across active cascades (preserving `<= 0.0` fallback if a raw test buffer omits `CascadeShadowPart`).
  - Uses orthographic `.xyz` affine dot products (`m[0].xyz * p.x + ... + m[3].xyz`) for cascade projection and 2D `.xy` affine math in `shadowCloudAt`.

### H2 (`heightfield.ts` + `layout.ts` + `shadow-sample.wgsl`): Heightfield Division Elimination (`hfInvHalf`, `hfMeta`, `tan(theta/2)`) & `sh_f` Blend
- Added `hfInvHalf: array<vec4<f32>, 2>` (offset `116`, storing `1 / hfHalfM(i)`) and `hfMeta: vec4<f32>` (offset `124`, storing `0.5 + 0.5 / HF_TEXELS`), uploaded via `writeSlotIfChanged` (moved cleanly from `heightfield.ts` into `layout.ts` so `heightfield.ts` stays at `892 <= 892` LOC).
- In `shadowRingPos`: replaced the second per-pixel division `(worldPos.x * u) / (2.0 + u2 * (0.5 - u2 * 0.125))` with the exact 5th-order Maclaurin product `0.5 * worldPos.x * u * (1.0 - u2 * (0.25 - u2 * 0.125))` (`< 1e-6 m` error across `radius = 150,000,000 m`).
- In `shadowHfSampleLevel` & `shadowHeightfieldAt`: replaced `/ lv.z` and `0.5 / texels` divisions with `hfInvHalf` multiply and precomputed `hfMeta.x` UV center (preserving fallback checks cleanly), and moved edge-blend arithmetic (`keep0`, `keep1`, `acc`) to `sh_f` (`f16` when `shader-f16` is active).

## Verification

### Off-GPU Gate (`H1 + H2`)
- `packages/render/src/shadows/heightfield.ts`: `892` LOC (`<= 892` cap); `layout.ts`: `74` LOC; `cascade-part.ts`: `597` LOC.
- `pnpm --filter @arcward/render typecheck`: PASS (`0` errors).
- `pnpm --filter @arcward/render exec vitest run --project node src/shadows/ src/models/pass.test.ts src/terrain/pass-lifecycle.test.ts`: `11/11` files, `137/137` tests PASS (`2.17 s`).
- `TURBO_FORCE=true pnpm check --strict --browser=none`: pending execution below.

### On-GPU Design 64 `ABBAABBA` & Visual Parity
- Pending `[chromium-slot]` turn on Apple M3 Max GPU.
