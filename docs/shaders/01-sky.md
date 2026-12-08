# 01. Analytic Ring Sky Pass (`order = 100`)

- **Pass:** `SkyPass` (`name = 'sky'`, `order = PASS_ORDER.sky = 100`, `export const flag = 'render-sky'`)
- **Source files:**
  - `packages/render/src/sky/pass.ts` — pipeline, `SkyUniforms` upload, mipmapped overview upload (`uploadOverview`)
  - `packages/render/src/sky/sky.wgsl` — full-screen analytic ray-cylinder / rim-wall / plate / star / air shader
  - `packages/render/src/sky/geometry.ts` — float64 CPU mirror (`makeSkyCameraSetup`, `writeSkyCameraUniforms`)
  - `packages/render/src/sky/atmosphere.ts` — shared flat-slab atmosphere (`SKY_ATMOS_WGSL`, `evalNearAtmosphere`, `evalFarAtmosphere`)
  - `packages/render/src/sky/light-compat.ts` — `SKY_LIGHT_WGSL` (`lightSampleAtVec4` mirror) and `packSkyLightBlock` fallback
  - `packages/render/src/sky/overview.ts` — procedural stand-in overview and mipmap builder (`prepareOverviewBand`, `buildAlbedoMipLevels`)
- **Targets:** writes `scene colour` (`rgba16float`, `loadOp: 'load'`); **no depth attachment** (runs first behind all geometry).
- **GPU budget:** `1.5 ms` at 1080p integrated GPU (M1) / `0.5 ms` laptop, `0.6 ms` hero (M1.5).
- **M1 real-GPU baseline (`apple metal-3`, 1920×1080, dpr 1, PR #139):** `2,318.2 fps` (`< 0.43 ms` total frame including tone map), 0 errors; 9 full-resolution screenshots visually inspected covering `great`, `orbital`, `tuned`, and `small` (workbench also includes `bishop`).

## Shader composition

`SKY_SHADER_WGSL` in `packages/render/src/sky/pass.ts` concatenates four WGSL fragments in order:

```text
FRAME_UNIFORMS_WGSL (@arcward/core)
  + SKY_LIGHT_WGSL (lightSampleAtVec4)
  + SKY_ATMOS_WGSL (skyNearAtmosphere, skyFarAtmosphere)
  + sky.wgsl (SkyUniforms, vs, starfield, limbDarkening, fs)
```

Full-screen triangle vertex shader (`vs`, `draw(3)`): emits clip-space coordinates `(-1,-1), (3,-1), (-1,3)` with `z = 0.0` (no vertex buffer).

## Bind group layout (`@group(0)`)

| Binding | Stage | Resource | Format / Size | Purpose |
| ---: | --- | --- | --- | --- |
| `0` | `FRAGMENT` | `frame: FrameUniforms` | Uniform, `304 B` | Shared per-frame camera, ring, star, light, viewport |
| `1` | `FRAGMENT` | `sky: SkyUniforms` | Uniform, `144 B` (36 floats) | Float64-precomputed dimensionless ratios + fallback light block |
| `2` | `FRAGMENT` | `overviewAlbedo` | `texture_2d<f32>`, `rgba8unorm`, full mip chain | Ring overview colour (`rgb` linear albedo, `a` water mask) |
| `3` | `FRAGMENT` | `overviewHeights` | `texture_2d<f32>`, `r16float`, 1 mip | Filterable overview elevation (m) for arch slope relief |
| `4` | `FRAGMENT` | `overviewSampler` | `sampler` (`filtering`) | `repeat` in U (`sNorm`), `clamp-to-edge` in V (`uNorm`), trilinear |

### `SkyUniforms` layout (`144 B`, `sky.wgsl:12-25`)

| Field | Offset (B) | Lanes (`x, y, z, w`) |
| --- | ---: | --- |
| `cam` | 0 | `camSNorm` `[0, 1)`, `eh = h / R`, `rc = 1 - eh`, `cCyl = eh * (2 - eh)` |
| `band` | 16 | `halfWOverR = (W/2)/R`, `rOverHalfW = R/(W/2)`, `u0Norm = u/(W/2)`, `u0OverR = u/R` |
| `shell` | 32 | `wallOverR = rimWallHeightM / R`, `airOverR = airThickM / R`, `cAir = (airOverR - eh) * (2 - airOverR - eh)`, `verticalTau = clamp(haze * density, 0, 2.5)` |
| `atmos` | 48 | `tintRGB.r`, `tintRGB.g`, `tintRGB.b` (linear), `inertialAngleRad` `[0, 2π)` |
| `overview` | 64 | `overviewWidth`, `overviewHeight`, `overviewMaxMip`, `ringCondition` (`pristine=1.0`, `weathered=0.85`, `failing=0.5`, `wrecked=0.2`) |
| `fallbackLight` | 80 | `array<vec4<f32>, 4>` (64 B): identical to `FrameUniforms.light`; used whenever `frame.light[0].y <= 0.0` |

## Fragment stages (`sky.wgsl:124-607`)

1. **View ray & angular pixel footprint:** Unprojects `fragPos` at reversed-Z near plane `d = 1.0` via `frame.invViewProj`, normalizing `dir`, and evaluates `pixAng = max(max(length(dpdx(dir)), length(dpdy(dir))), 1e-5)` in uniform control flow for analytical anti-aliasing and overview mip selection.
2. **Analytic ray–cylinder intersection (`cCyl`, `rc`):** Solves `a*t² - 2*b*t - cCyl = 0` in dimensionless units of `R` (`a = dir.x² + dir.z²`, `b = rc * dir.z`) using the cancellation-free quadratic root `select(cCyl / (sq - b), (b + sq) / a, b >= 0.0)`. Handles interior (`cCyl > 0`), datum (`cCyl == 0`), and exterior (`cCyl < 0`, flying past `h > 2R` showing outer hull + inner band) cameras. Band edges `u ∈ [-1, 1]` are analytically box-filtered with `duFoot = t * pixAng * rOverHalfW` so hairline great-ring arches never alias or shimmer.
3. **Analytic rim walls (`u = ±W/2`):** Intersects both rim planes and evaluates wall height above the floor via the cancellation-free identity `wallH = (cCyl + tw * (2b - a * tw)) / (1 + rq)`, shading lower weathered rock inside the air shell, glacial frost near `0.72 * airOverR`, dark megastructure basalt/alloy in vacuum, and a sunlit rim lip.
4. **Dual air-shell optical depths (`m1`, `m2`):** Computes airmass through the local air slab (`m1`) and, when hitting the distant inner arch or rim wall past air-shell re-entry, the far air shell (`m2`) via the cancellation-free identity:
   ```wgsl
   m2 = (farRemFrac * (2.0 - airOverR - hHit)) / max(sqHit + sd, 1e-12);
   ```
   This avoids `f32` catastrophic subtraction when `airOverR ≈ 1.96 × 10⁻⁷` on a great ring.
5. **Inertial starfield & arch shading:** Rotates `dir` by `inertialAngle` (camera angle + ring spin) for a fixed two-layer jittered integer-hash starfield + galactic dust band. Inner arch hits sample `overviewAlbedo` at `lod = clamp(log2(max(dsTex, duTex, 1.0)), 0, overviewMaxMip)`, perturb local normals from `overviewHeights`, evaluate remote lighting via `lightSampleAtVec4(light0, light1, light2, sNorm, uSample)` (avoiding Metal 3 array-by-value crash `#165`), add Schlick-Fresnel ocean glint on `waterMask`, and apply `skyFarAtmosphere(tau2, ...)` for the thin blue atmospheric limb.
6. **Light source rendering:**
   - **Scheme A (`lightKind < 0.5`, Shadow Squares):** Analytically intersects the inner shadow-plate cylinder (`r = pOverR`) for both near (dark silhouette with 2 px backlit rim glow) and far (sunlit inner face) plates, draws the limb-darkened central star disc (`limbDarkening(rNorm)`), asymmetric eclipse corona streamers, and partial-eclipse diamond ring.
   - **Scheme B (`lightKind < 1.5`, Orbital):** Horizon-reddened orbiting star disc occluded by the ring and rim walls, plus low-sun twilight warmth.
   - **Scheme C (`lightKind >= 1.5`, Artificial):** M1 stand-in axis-line / track-sun glow (upgraded by `light-artificial` `#35`).
7. **Near flat-slab atmosphere:** Applies `skyNearAtmosphere(tau1, tintRGB, starCol, localLight.skyLight, warmth, sunCos)` and attenuates deep-space stars behind bright sunlit air.

## Shared contract with `render-atmosphere` (Wave 4, `#36`)

`packages/render/src/sky/atmosphere.ts` exports both `SKY_ATMOS_WGSL` and exact TypeScript mirrors (`skyVerticalTau`, `skyAtmosParams`, `evalNearAtmosphere`, `evalFarAtmosphere`).
Wave 4 `render-atmosphere` (`order = 300`) consumes these exact functions/parameters so terrain aerial perspective joins the sky pass's horizon with `< 1%` discrepancy at the far plane.

## Planned M1.5 upgrades

- **`light-artificial` (`#35`):** Replace Scheme C fallback with physical `axis-line` spine / `track-sun` directional shroud + condition-driven dead segments and flicker.
- **`worldgen-overview` wiring (`#39` / `#40`):** Replace stand-in procedural overview with live `JobPool` streamed `OverviewData` bands via `SkyPass.uploadOverview()`.
- **`render-atmosphere-hifi`:** Upgrade single-scatter analytic slab to Hillaire (2020) transmittance + multiple-scattering + sky-view LUTs (`order = 20` Prepare compute) and arch brightness dial.
