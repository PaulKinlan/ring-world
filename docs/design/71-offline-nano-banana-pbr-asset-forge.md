# 71 · Offline Nano Banana 3 PBR Asset Forge

Status: **Accepted architecture & Wave 39 specification** (decision
`docs/decisions/2026-12-13-offline-nano-banana-pbr-asset-forge.md`, approved by Paul 2026-12-13;
tracked in `#5646`, `#5647`, `#5648`).

## 1. Purpose and Non-Negotiable Invariants

Arcward renders an infinite universe of unique ring habitats from compact seeds, using one shared
physical light model (`docs/design/34-rendering-pipeline.md`) and colour-free detail maps tinted by
province generation (`docs/decisions/2026-12-08-hybrid-surface-textures.md`). The current 13-surface
library (`assets/surfaces/`) is built from terrestrial CC0 photogrammetry scans (Poly Haven and
ambientCG), while close-range fauna surfaces (`packages/render/src/fauna/fauna.wgsl`) rely on
analytic scalar noise.

This design specifies an **offline-first Nano Banana 3 PBR Asset Forge** inside `tools/surfaces/`
and `tools/models/` that elevates alien terrain biomes, Builder megastructure masonry, ring-native
fauna carapaces/plumage, and future alien flora cards while strictly upholding every Arcward
invariant:

| Invariant | Binding Requirement |
| --- | --- |
| **Offline-first Tier-0** | Nano Banana 3 runs **only offline at authoring/build time**. Runtime ships static packed assets: `$0`/player, `0 ms` inference latency, 100% deterministic and offline-playable (`docs/design/65-client-first-layering-and-transport.md`). |
| **Strictly colour-free textures** | Zero baked RGB albedo in terrain surfaces or fauna/model skins. Every pixel's hue, saturation, seasonal shift, and dusk bioluminescence comes from province/species/culture palettes in WGSL (`docs/design/15-province-themes.md`, `33-visual-target.md`). |
| **Zero WASM texture decoders** | All GPU textures pack into `BC5 KTX2` (`VK_FORMAT_BC5_UNORM_BLOCK` / WebGPU `bc5-rg-unorm`, KTX 2.0 `KTX_SS_ZLIB = 3`, decompressed natively via `DecompressionStream('deflate')`) with RGB8 PNG fallbacks (`rgba8unorm`, no alpha channel). |
| **Colour-free Meshopt `.glb` meshes** | Runtime `.glb` files keep `MODEL_VERTEX_LAYOUT` (stride 24: `POSITION`, `_NORMAL_OCT`, `TEXCOORD_0`, `_MASKS`), contain zero embedded `materials`/`textures`/`images`/`samplers` (`tools/check/src/models.ts`), and compress vertex/index streams with `EXT_meshopt_compression` (`#5450`). |
| **Zero cold-boot bloat** | Bare `/` initial HTML/JS adds `+0 B` and `+0` eager network requests. Surfaces and fauna skins stream asynchronously post-first-view behind existing `?flags=surfaces` and `?flags=fauna` pipelines, initializing to `1x1` neutral placeholders on frame 0. |
| **Zero new npm dependencies** | All tooling uses Node `>= 22.18` built-ins (`node:zlib`, `node:crypto`, `node:fs`) and existing `ffmpeg` CLI (`AGENTS.md` Rule 10). |
| **Rule 5 provenance & IP hygiene** | Every generated asset sits beside `SOURCE.md` and `prompt.json` recording the exact prompt, generator model, SHA-256 source digest, and deterministic CLI command. Prompts and identifiers use original hard-SF vocabulary (`tools/check/src/ip-hygiene.ts`). |

---

## 2. Offline Nano Banana 3 -> BC5 KTX2 Conversion Pipeline

All conversion and verification logic lives in a dedicated pure-TypeScript module
**`tools/surfaces/from-height.ts`** (`<= 600` LOC, keeping `tools/surfaces/pack.ts` within its
`1231`-LOC god-file ratchet in `tools/check/src/ratchets/god-files-allowlist.json`).

```mermaid
flowchart LR
  A["Nano Banana 3<br/>Square Seamless Plate<br/>(1024 or 2048 px)"] --> B["Colour-Strip<br/>sRGB -> Linear Y<br/>(Zero Chroma)"]
  B --> C["Illumination Detrend<br/>+ Seamlessness Gate<br/>(Wrap RMSE + 2D FFT)"]
  C -->|"Pass (or --repair-seam)"| D["Percentile Stretch<br/>Linear Height Plane<br/>(Uint8 N x N)"]
  D --> E["3-Octave Scharr<br/>OpenGL +Y Normals<br/>(nx, ny -> Uint8)"]
  D --> F["Cavity AO + Slope<br/>Linear Roughness<br/>(RoughnessProfile)"]
  E --> G["tools/surfaces/pack.ts<br/>BC5 KTX2 (ZLIB) +<br/>RGB8 PNG Fallback"]
  F --> G
  D --> G
  G --> H["assets/surfaces/<br/>+ manifest.json<br/>+ SOURCE.md"]
```

### 2.1 Stage 1 — Authoring & Plate Capture

1. Generate square `1:1` (`2048x2048` preferred; `1024x1024` minimum for fauna skins) orthographic
   plates with Nano Banana 3 using flat, shadowless, diffuse overhead lighting so pixel luminance
   monotonically encodes geometric elevation/relief rather than directional cast shadows.
2. Pin the raw plate's SHA-256 digest in `tools/surfaces/alien-catalog.ts` (for terrain surfaces) or
   `assets/models/fauna/<plan>/SOURCE.md` (for fauna skins), and commit `prompt.json` + `SOURCE.md`
   beside the packed outputs so the pipeline is fully reproducible and auditable without bloating git
   with multi-megabyte uncompressed raw plates (raw plates are cached under `.cache/surfaces-raw/`
   or stored as deterministic height sources referenced by SHA-256).

### 2.2 Stage 2 — Colour-Stripping & Toroidal Illumination Detrending

1. Decode the source image to square `N x N` (`N` power of two, `512`..`2048`) RGB24 via `ffmpeg`
   (`scale=N:N:flags=area` + `-pix_fmt rgb24`, matching `tools/surfaces/pack.ts`).
2. Strip all chroma immediately by converting sRGB channels `[0, 1]` to linear light (`c_lin = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055)^2.4`) and taking Rec. 709 linear luminance:
   `Y = 0.2126 * R_lin + 0.7152 * G_lin + 0.0722 * B_lin`.
3. **Illumination gradient diagnostic:** Fit a linear plane `a * (x/N - 0.5) + b * (y/N - 0.5) + c`
   via closed-form least squares. Compute `tiltMagnitude = Math.hypot(a, b)`.
   - Reject raw plates with severe directional lighting bias (`tiltMagnitude > 0.16` before
     detrending, or `> 0.04` after detrending).
4. **Periodic toroidal detrending:** Convolve `Y` with a separable toroidal Gaussian blur of radius
   `sigma = N / 10` (3-pass toroidal box approximation in `O(N^2)` exact integer/f64 arithmetic) to
   obtain macro lighting envelope `L_macro`, then form `H_detrend = Y - (L_macro - mean(Y))`. This
   eliminates macro vignette/shading blocks that cause obvious checkerboard repetition at 20–100 m
   distance without erasing meso-scale bevels or strata.

### 2.3 Stage 3 — Toroidal Seamlessness Verification & Optional Repair

Every plate passes a deterministic two-metric seamlessness gate (`verifySeamlessness`) before
normal extraction:

1. **Boundary Wrap Gradient Ratio (`seamRatioH`, `seamRatioV`):**
   - Measure RMSE across the horizontal wrap seam `x = 0` vs `x = N - 1` (`rmseWrapH`) and compare
     against the interior column-to-column baseline RMSE across `x = 0..N-2` (`rmseIntH`):
     `seamRatioH = rmseWrapH / Math.max(rmseIntH, 1e-4)`.
   - Measure `seamRatioV` identically across `y = 0` vs `y = N - 1` vs interior rows.
   - **Pass gate:** `seamRatioH <= 1.35` and `seamRatioV <= 1.35`.
2. **Half-Tile Rolled Spectral Axis Cross-Energy (`crossEnergyRatio`):**
   - Roll the detrended height plane toroidally by `(N / 2, N / 2)` so the original tile borders sit
     along the center cross `x = N/2` and `y = N/2`.
   - Downsample to `128x128` (exact toroidal box filter) and run a deterministic radix-2 2D FFT
     (zero external dependencies, `< 8 ms` in Node).
   - Compare high-frequency energy strictly on the `u = 0` / `v = 0` spectral axes against adjacent
     off-axis rings (`|u| in [1, 2]` / `|v| in [1, 2]`): a discontinuous step seam produces a bright
     spectral cross (`crossEnergyRatio >> 1.5`).
   - **Pass gate:** `crossEnergyRatio <= 1.50`.
3. **Optional deterministic periodic repair (`--repair-seam`):**
   - If a plate fails `seamRatio > 1.35` or `crossEnergyRatio > 1.50`, `--repair-seam` applies a
     deterministic half-tile roll + raised-cosine diamond cross-blend (blending low-frequency and
     high-frequency bands separately over a 14% seam band so relief contrast stays sharp) and
     re-runs `verifySeamlessness`. Plates that still fail after repair abort packing with a
     diagnostic JSON report so visible seams never enter `assets/surfaces/`.

### 2.4 Stage 4 — Percentile Height Normalization & Multi-Scale Scharr OpenGL `+Y` Normals

1. **Height normalization:** Compute `p02` and `p98` quantiles of `H_detrend`, remap
   `[p02, p98] -> [0.04, 0.96]` (optionally inverted via `heightInvert: true` when dark regions
   represent raised features), clamp `[0, 1]`, and quantize to `height: Uint8Array` (`N * N`).
2. **Multi-scale 3-octave Scharr derivative pyramid:**
   - Build 3 toroidal power-of-two height octaves (`H0` at `N`, `H1` at `N/2`, `H2` at `N/4`) via
     exact 2x2 box downsampling.
   - On each octave `k`, evaluate the rotationally accurate 3x3 Scharr gradient with toroidal index
     wrapping:
     ```text
     gx = (-3*h[-1,-1] + 3*h[+1,-1] - 10*h[-1,0] + 10*h[+1,0] - 3*h[-1,+1] + 3*h[+1,+1]) / 32
     gy = (-3*h[-1,-1] - 10*h[0,-1] - 3*h[+1,-1] + 3*h[-1,+1] + 10*h[0,+1] + 3*h[+1,+1]) / 32
     ```
   - Bilinearly upsample `(gx_1, gy_1)` and `(gx_2, gy_2)` back to `N x N` and combine with octave
     weights `(w0, w1, w2) = (0.50, 0.35, 0.15)` (configurable per material). Multi-scale fusion
     gives crisp 1-texel bevel edges alongside strong meso-scale silhouettes at 5–30 m without
     single-pixel specular fizz.
3. **OpenGL `+Y` tangent-space convention (matching `assets/surfaces/manifest.json`):**
   - Image row `y` increases downward (`+v`), whereas OpenGL tangent-space `+Y` points upward
     (`-v`). Therefore a surface rising downward (`gy > 0`) tilts its outward normal toward `+Y`:
     ```text
     nx = -gx_combined * normalStrength
     ny = +gy_combined * normalStrength
     nz = 1.0
     invLen = 1 / hypot(nx, ny, nz)
     (nx, ny, nz) *= invLen
     ```
   - Clamp `nz >= 0.05` (no inverted tangents), then quantize `normalX = round((nx * 0.5 + 0.5) * 255)`
     and `normalY = round((ny * 0.5 + 0.5) * 255)`.
   - **Normal sanity check:** Assert `|mean(nx)| <= 0.03` and `|mean(ny)| <= 0.03` (zero systematic
     tilt bias) and `>= 99%` of texels have `nz >= 0.35`.

### 2.5 Stage 5 — Cavity-AO & Slope-Aware Linear Roughness Derivation

Real materials are rougher inside dust-trapping crevices and fractured edges than on worn raised
plates. Each catalog entry defines a declarative `RoughnessProfile`:

```ts
export interface RoughnessProfile {
  /** Baseline linear roughness on flat raised surfaces [0.08, 0.98]. */
  readonly baseRoughness: number;
  /** Additional roughness added inside concave cavities / recessed seams [-0.3, 0.6]. */
  readonly cavityBoost: number;
  /** Additional roughness along steep micro-slopes / fractured edges [0, 0.5]. */
  readonly slopeRoughen: number;
  /** Subtle high-frequency micro-roughness variation amplitude [0, 0.2]. */
  readonly microDetailWeight: number;
  /** Hard output clamp range [minRoughness, maxRoughness]. */
  readonly minRoughness: number;
  readonly maxRoughness: number;
}
```

At each texel:
- `H_blur` = toroidal Gaussian blur of `height` (`sigma = max(2, N / 64)`).
- `cavity = clamp((H_blur - height) * 3.0, 0, 1)` (bright inside seams, grooves, pores; `0` on
  raised plateaus).
- `gradMag = clamp(hypot(gx_combined, gy_combined) * 4.0, 0, 1)`.
- `rough = clamp(baseRoughness + cavity * cavityBoost + gradMag * slopeRoughen + (0.5 - height) * microDetailWeight, minRoughness, maxRoughness)`.
- Quantize to linear uint8 `roughness[i] = round(rough * 255)`.
- If an optional explicit roughness hint plate (`--roughness <png>`) is provided, blend it linearly
  into `[minRoughness, maxRoughness]` with deterministic weighting.

### 2.6 Stage 6 — `tools/surfaces/pack.ts` Integration & Byte-Budget Architecture

#### Catalog Extension (`LocalHeightSource`)
Extend `tools/surfaces/catalog.ts` with:
- `SurfaceProvider = 'Poly Haven' | 'ambientCG' | 'Arcward Nano Banana 3'`
- `LocalHeightSource`:
  ```ts
  export interface LocalHeightSource {
    readonly kind: 'local-height';
    /** Repo-relative path to raw or cached height/relief source plate (verified via SHA-256). */
    readonly sourcePath: string;
    readonly sourceSha256: string;
    /** Optional paired linear roughness plate path & SHA-256. */
    readonly roughnessPath?: string;
    readonly roughnessSha256?: string;
    /** Repo-relative path to Rule 5 prompt provenance JSON (`assets/surfaces/sources/<id>/prompt.json`). */
    readonly promptFile: string;
    readonly generatorModel: string;
    readonly normalStrength: number;
    readonly heightInvert?: boolean;
    readonly repairSeam?: boolean;
    readonly roughnessProfile: RoughnessProfile;
  }
  ```
- Keep `tools/surfaces/alien-catalog.ts` cleanly decoupled so Wave 39 Slice 1 (`#5646`) and Slice 2
  (`#5647`) have strictly disjoint `owns`. Slice 1's `loadSurfaceCatalog()` combines
  `SURFACE_CATALOG` (13 terrestrial CC0 scans) with optional `alien-catalog.ts` when present.

#### Honest Byte-Budget Accounting (13 -> 19 Surfaces)
Measured committed library totals on `origin/main` (13 terrestrial surfaces, `assets/surfaces/README.md`):

| Tier & Format | 13 Terrestrial Surfaces | Original Cap | Headroom Before Alien Pack |
| --- | --- | --- | --- |
| 1K BC5 KTX2 (`1024` normal + `512` hr) | `9.63 MB` (`740 KB` avg) | `12.00 MB` | `2.37 MB` |
| 2K BC5 KTX2 (`2048` normal + `1024` hr) | `37.77 MB` (`2.91 MB` avg) | `40.00 MB` | `2.23 MB` |
| 1K Fallback PNG (`512` normal + `256` hr) | `8.04 MB` (`618 KB` avg) | `12.00 MB` | `3.96 MB` |
| 2K Fallback PNG (`1024` normal + `512` hr) | `32.06 MB` (`2.47 MB` avg) | `40.00 MB` | `7.94 MB` |

Adding 6 new alien surfaces (`13 -> 19`, `+46%` surface variety) cannot physically fit 6 more
`2048x2048` BC5 normal maps inside `2.23 MB` (`370 KB` each) without destroying normal PSNR below
`24 dB`. Therefore, Wave 39 enforces **two complementary budgets** so **actual player downloads
shrink** while total repo asset growth stays strictly ratcheted:

1. **Per-surface strict caps (enforced by `tools/surfaces/pack.ts --verify`):**
   - `BUDGET_1K_PER_SURFACE_MAX_BYTES = 850_000` (`<= 850 KB` per surface @ 1K BC5 & 1K fallback;
     target `<= 650 KB` for detrended Nano Banana 3 plates).
   - `BUDGET_2K_PER_SURFACE_MAX_BYTES = 3_200_000` (`<= 3.20 MB` per surface @ 2K BC5 & 2K fallback;
     target `<= 2.60 MB` for Nano Banana 3 plates).
   - Quality floor: `normalPsnr2kDb >= 28.0 dB` and `hrPsnr2kDb >= 36.0 dB`.
2. **Whole-library calibrated caps (19 surfaces in `assets/surfaces/manifest.json`):**
   - `bc1kMaxBytes`: `16_000_000` (`16.00 MB`, expected measured `~13.0–13.8 MB`).
   - `bc2kMaxBytes`: `56_000_000` (`56.00 MB`, expected measured `~51.0–53.5 MB`).
   - `fallback1kMaxBytes`: `16_000_000`, `fallback2kMaxBytes`: `56_000_000`.
3. **Active-province-scoped lazy streaming (`packages/render/src/terrain/materials/streaming.ts`):**
   - Today `SurfaceLibrary.startStreaming()` eagerly queues all 13 surfaces (`9.63 MB` 1K /
     `37.77 MB` 2K) even though a province only renders **`4` active layers + `1` snow layer = `5`
     surfaces** (`<= 3.8 MB` @ 1K BC5, `<= 14.8 MB` @ 2K BC5).
   - Slice 2 (`#5647`) adds province-scoped streaming: on initial landing, stream **only the active
     province's unique layers** (typically 4–5 surfaces, `<= 4.5 MB` @ 1K BC5 / `<= 16.0 MB` @ 2K
     BC5 — **more than 50% smaller download per player than today**!) and lazily stream newly needed
     layers only when `setProvince()` transitions to a province referencing unresident layer IDs.

---

## 3. Concrete Initial Asset Catalog & Art-Direction Prompts

All prompts below follow `AGENTS.md` Rule 5 and `tools/check/src/ip-hygiene.ts` (original hard-SF
vocabulary, zero external franchise terms). Every Nano Banana 3 prompt shares this **Global
Technical Suffix**:

> **Global Technical Suffix (appended verbatim to every surface & skin prompt):**
> `Strictly top-down 90-degree orthographic macro view, flat shadowless diffuse overhead laboratory illumination, neutral mid-grey clay-like albedo with zero painted colours, height encoded purely in subtle tonal relief, seamlessly tileable horizontally and vertically with matching opposite borders, ultra-crisp micro-detail, zero perspective distortion, zero vignette, zero text, zero watermarks.`

### 3.1 Six Ring-Native Alien Terrain & Builder Surfaces (`assets/surfaces/`, layers `13..18`)

Existing layers `0..12` remain unchanged at their exact indices so no existing surface reference
breaks. The 6 new alien surfaces append at indices `13..18`:

| Layer | Surface ID | Category | Tile Scale (m) | Target Mean H / R | `normalStrength` | `RoughnessProfile` (`base / cavity / slope / clamp`) | Primary Provinces & Shader Roles |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 13 | `builder-alloy-plate` | `alloy` | `3.0` | `0.55` / `0.34` | `3.2` | `0.28 / 0.38 / 0.14 / [0.18, 0.72]` | Foundation exposures (`materialId === 5u`), Machine Coast, Builder landing pads & hull floor |
| 14 | `xenomoss-lattice` | `moss` | `1.8` | `0.62` / `0.74` | `3.8` | `0.68 / 0.24 / 0.10 / [0.52, 0.94]` | Redwold, Bloom Downs, Glow Fen (high-strangeness alien vegetative carpet tinted by province `grass`) |
| 15 | `columnar-basalt` | `rock` | `3.5` | `0.50` / `0.68` | `4.4` | `0.60 / 0.30 / 0.16 / [0.42, 0.92]` | Needle Sea spires, Ember Breach cliffs, volcanic ridges (triplanar cliff bedrock slot) |
| 16 | `monolith-relief` | `ruin` | `2.5` | `0.52` / `0.50` | `3.6` | `0.44 / 0.36 / 0.14 / [0.30, 0.86]` | Stillwater Pans ancient causeways, Banded Reach terraces, Builder monolith plinths & ruin plazas |
| 17 | `chitin-strata` | `strata` | `3.0` | `0.48` / `0.40` | `4.0` | `0.34 / 0.34 / 0.16 / [0.22, 0.76]` | Banded Reach slope aprons, Amber Erg wind-carved crusts, alien sedimentary terraces |
| 18 | `alien-bark-plated` | `bark` | `1.5` | `0.56` / `0.80` | `4.2` | `0.74 / 0.22 / 0.12 / [0.58, 0.96]` | Redwold root-hall slopes, giant dome-tree trunks & gnarled alien flora roots |

#### Art-Direction Prompts (Terrain & Builder Surfaces)

1. **`builder-alloy-plate`**
   - *Prompt:* `Interlocking precision-machined megastructure hull armor plates made of ancient structural alloy, large asymmetrical bevelled hexagonal and rectangular panels separated by recessed thermal expansion channels, micro-milled brushed surface grain, flush recessed circular inspection ports and countersunk structural rivets along panel perimeters, subtle micro-pitting from millennia of exposure.` + Global Technical Suffix.
   - *WGSL remix:* Tinted by province `rock` / Builder culture steel-titanium tones; low `meanRoughness` (`0.34`) catches crisp grazing starlight while recessed expansion seams stay matte (`~0.66`).

2. **`xenomoss-lattice`**
   - *Prompt:* `Dense alien botanical ground-cover carpet formed of interlocking fibrous cellular moss cushions and delicate branching mycelial latticework, organic hexagonal-voronoi sponge pores surrounded by velvety raised spore-tuft ridges, multi-scale tangled tendrils filling shallow hollows, completely non-terrestrial botanical micro-topography.` + Global Technical Suffix.
   - *WGSL remix:* Tinted into Redwold crimson-rose, Bloom Downs emerald-violet, or Glow Fen deep dusk violet using province `grass` + `paletteOffsets`, with seasonal dry-tint (`surfaceApplyDryGrass`) preserved cleanly.

3. **`columnar-basalt`**
   - *Prompt:* `Tightly packed fractured pentagonal and hexagonal basaltic rock columns viewed straight on, sharp stepped cleavage planes at varied fracture heights, crisp vertical cooling joints and crystalline micro-fractures across flat broken column faces, angular volcanic mineral grain and shallow splintered crevices.` + Global Technical Suffix.
   - *WGSL remix:* Sampled with Whiteout triplanar mapping on steep cliff walls (`needle-sea` spires, `ember-breach` fractures), catching sharp directional shadow edges from the shared star light.

4. **`monolith-relief`**
   - *Prompt:* `Weathered ancient monolithic architectural masonry carved with fine geometric non-linguistic relief friezes, recessed concentric astronomical arc grooves, precision stepped bevel channels, mathematical tick-marks, and subtly eroded stone-ceramic slab joints with hairline age fissures.` + Global Technical Suffix.
   - *WGSL remix:* Tinted by province stone/sand/alloy palettes on ancient terraces, Stillwater Pans causeways, and Builder monoliths so every ring culture manifests unique stone/ceramic/metal architecture from one colour-free relief.

5. **`chitin-strata`**
   - *Prompt:* `Overlapping curved calcified biological-mineral strata plates resembling ancient fossilized carapace shelves and wind-eroded layered reef shale, smooth slightly domed ridge crests stepping down into sharp undercut laminae crevices, subtle longitudinal rib striations across each curved plate.` + Global Technical Suffix.
   - *WGSL remix:* Pairs with `surfaceStrataTint` in `banded-reach` and `amber-erg`; waxy `meanRoughness` (`~0.40`) contrasts with matte desert sand so strata ridges glint cleanly at golden hour.

6. **`alien-bark-plated`**
   - *Prompt:* `Exotic giant-tree alien bark composed of overlapping thick tessellated diamond and shield-shaped dermal plates separated by deep sinuous sap-vein fissures, fine vertical fibrous grain etched across each raised plate, gnarled nodular ridges and organic weathered plate edges.` + Global Technical Suffix.
   - *WGSL remix:* Tinted by `@arcward/content` `PlantSpecies.barkColour` and province soil-rock tones on Redwold root floors and future trunk detail shading.

#### Terrain Shader & Uniform Expansion (`packages/render/src/terrain/`)
Expanding from 13 to 19 surfaces requires one clean, self-contained layout bump inside
`packages/render/src/terrain/` (zero `packages/core` changes):

- `packages/render/src/terrain/materials/manifest.ts`:
  - Append the 6 new IDs at indices `13..18` in `SURFACE_IDS`, `SURFACE_INDEX`, and `SURFACE_DEFAULTS`.
  - Bump `SURFACE_META_SLOTS` from `16` to `32` (next power-of-two bound, leaving 13 spare slots for
    future waves without another uniform-layout resize).
- `packages/render/src/terrain/materials/provinces.ts`:
  - Update `SURFACE_UNIFORMS_BYTES` from `29 * 16` (`464 B`) to `45 * 16` (`720 B`, adding 16 `vec4`
    slots to `layerStats`) and update `canopyColorA`/`canopyColorB` word offsets accordingly (`108` ->
    `172`, `112` -> `176`).
  - Wire alien surfaces into province sets (e.g., `needle-sea` cliffs -> `columnar-basalt`,
    `banded-reach` slopes -> `chitin-strata`, `stillwater-pans` bedrock -> `monolith-relief`,
    `redwold` flat cover / root slopes -> `xenomoss-lattice` / `alien-bark-plated`, foundation
    exposure override -> `builder-alloy-plate`), with `?flags=no-alien-surfaces` or province-style
    switching allowing instant A/B visual comparison on preview URLs.
- `packages/render/src/terrain/terrain-material.wgsl`:
  - Change `layerStats: array<vec4<f32>, 16>` to `layerStats: array<vec4<f32>, 32>`.
  - Update every index clamp `min(..., 15u)` to `min(..., 31u)`.
  - Zero extra texture fetches per fragment (still strictly `<= 2` layers on laptop / `<= 4` layers
    on hero).

---

### 3.2 Five Ring-Native Fauna Tintable UV Skins (`assets/models/fauna/`, `tools/models/`, `packages/render/src/fauna/`)

#### Meshopt Colour-Free GLB + Sidecar BC5 KTX2 Skin Architecture
Arcward's repository guard (`tools/check/src/models.ts`) strictly forbids embedded `materials`,
`textures`, `images`, or `samplers` inside runtime `.glb` files. Rather than violating that rule
or baking fixed colours into creatures, fauna assets pair two clean, deterministic artifacts per
archetype under `assets/models/fauna/<plan>/`:

1. **Meshopt-compressed colour-free `.glb` (`<plan>.<sha8>.glb`):**
   - Normalized via `tools/models/src/fauna-import.ts` (`+x` forward, `+y` lateral, `+z` up,
     `bodyLength = 1.0`, grounded `minZ = 0` for `grazer`/`burrower`, 3 shared-vertex LODs within
     `[2800, 500, 180]` tris, `_MASKS` carrying `materialId 0..7`, baked vertex AO, edge wear, and
     `partId 0..5`), then compressed with `compressGlbWithMeshopt` (`tools/models/src/meshopt.ts`,
     `EXT_meshopt_compression`, lossless/sub-`1e-5 m` position parity, ~60–75% smaller transfer).
   - Decoded transparently in `packages/render/src/fauna/glb-override.ts` via `decodeRuntimeGlb`
     (`packages/render/src/models/glb-decoder.ts`).
2. **Colour-free tintable UV detail skin pair (BC5 KTX2 + RGB8 PNG fallback):**
   - `<plan>.skin.normal.ktx2` (`512x512`, `bc5-rg-unorm`, ZLIB, 10 mips, `<= 160 KB` each) +
     `<plan>.skin.normal.png` (`256x256` RGB8 fallback): OpenGL `+Y` tangent-space micro-normal
     detail aligned to the fauna body-space UV layout (`u = longitudinal nose-to-tail`, `v = ventral-to-dorsal wrap`).
   - `<plan>.skin.mr.ktx2` (`512x512`, `bc5-rg-unorm`, ZLIB, 10 mips, `<= 90 KB` each) +
     `<plan>.skin.mr.png` (`256x256` RGB8 fallback):
     - **`R` channel:** tintable **pattern/accent mask `[0, 1]`** (drives `mix(baseRgb, accentRgb, mask)`
       and modulates cavity micro-AO + dusk bioluminescent ridges — zero baked colour!).
     - **`G` channel:** linear **micro-roughness `[0, 1]`** (drives GGX specular highlight sharpness,
       velvety fur scatter, glossy wet scales, metallic chitin/alloy sheen).
   - **Combined budget across all 5 archetypes (5 Meshopt GLBs + 10 BC5 KTX2 + 10 PNG fallbacks):**
     `<= 2.50 MB` total (`~350–450 KB` per archetype), loaded strictly lazily post-first-view via
     `apps/web/src/fauna/fauna-models.ts` (`+0 B` on bare `/`).

#### The 5 Fauna Archetype UV Skin Prompts & Material Profiles

| Plan ID | Archetype | UV Grain Direction & Anatomy Zones | Target Roughness Range | Nano Banana 3 Art-Direction Prompt (+ Global Technical Suffix) |
| --- | --- | --- | --- | --- |
| `0` | `grazer` | Anisotropic fur flow along `+U` (head-to-tail); denser dorsal shoulder stripes at high `V`, softer belly fleece at low `V` | `0.58–0.88` (velvet fur + matte belly) | `Seamless animal-hide micro-relief texture of dense directional velvety fur tufts flowing horizontally left-to-right, subtle organic dappled shoulder-stripe ridge patterns transitioning into finer soft undercoat grain, crisp fine hair-clump micro-strands.` |
| `1` | `glider` | Layered feather rows radiating along wing span (`+U`), overlapping scalloped covert tiles & central rachis quills | `0.32–0.62` (sheened barbules + translucent tips) | `Seamless avian-alien wing plumage relief texture of tightly overlapping aerodynamic covert feathers and elongated primary feather vanes with fine parallel barbule striations, prominent central rachis shafts, and delicate scalloped trailing edges.` |
| `2` | `shoaler` | Tight hydrodynamic diamond-imbricated aquatic scales aligned nose-to-fluke (`+U`), subtle lateral-line groove band | `0.14–0.36` (glossy wet scales) | `Seamless hydrodynamic aquatic skin relief texture of sleek overlapping diamond-shaped wet scales aligned left-to-right in tight imbricated rows, crisp raised glossy scale rims, subtle longitudinal lateral-line sensory ridge band, fine pearlescent micro-striations.` |
| `3` | `burrower` | Segmented articulated mineral-chitin dorsal tergite plates with bevelled overlap seams, grit micro-pitting & abrasion scratches | `0.20–0.66` (waxed chitin crests vs gritty seams) | `Seamless armored arthropod-like alien carapace relief texture of overlapping segmented chitinous armor plates with deep bevelled hinge seams, fine mineral-pitted surface micro-grain, directional burrowing abrasion scratches, and raised dorsal ridge beads.` |
| `4` | `construct` | Brushed precision Builder alloy panels, hexagonal recessed service hatches, hairline expansion joints & geometric telemetry glyphs | `0.18–0.56` (brushed anodized alloy + recessed seams) | `Seamless precision-engineered autonomous probe hull skin relief of fine horizontally brushed metallic ceramic-alloy plating, recessed geometric micro-seams, hexagonal access panels, tiny circular sensor ports, and crisp incised geometric non-linguistic telemetry glyphs.` |

#### Runtime Shader Integration (`packages/render/src/fauna/`)
- Add `packages/render/src/fauna/skins.ts` (`<= 600` LOC, keeping `pass.ts` within its `956`-LOC
  god-file ratchet) creating two 5-layer `texture_2d_array<f32>` resources (`faunaSkinNormalTex`,
  `faunaSkinMrTex`) initialized to `1x1` neutral placeholders (`normal = (128, 128, 255)`,
  `mr = (0, 128, 0)`) on frame 0, bound at `@group(3)` in `FaunaPass`.
- In `packages/render/src/fauna/fauna.wgsl` (strictly inside `if (!FAUNA_IS_FAR && detailFade > 0.01)`):
  - Sample `faunaSkinNormalTex` and `faunaSkinMrTex` at layer `planId` (using `textureSample` or
    `textureSampleGrad` captured uniformly outside dynamic branches to stay 100% WebGPU uniformity
    compliant!).
  - Construct an attribute-free screen-space cotangent frame (`dpdx`/`dpdy` on `in.camRelPos` and
    `uv`, standard Mikkelsen/Schüler derivative TBN with determinant guard `> 1e-10`) so **zero
    extra vertex attributes** are added (`FAUNA_VERTEX_BYTES = 48` unchanged!).
  - Blend perturbed normal into `N` weighted by `detailFade * skinResidency[planId]`, blend
    `albedo` toward `accentRgb` using `skinMr.r`, and modulate `rough` using `skinMr.g` — while
    preserving `MAT_EYE`, `MAT_HORN`, `MAT_EMISSIVE`, `MAT_TRIM`, dusk bioluminescence, and backlit
    subsurface scattering (`sssStrength`) intact!
  - On `FAUNA_IS_FAR` (`LOD2 >= 90 m`), the entire skin sampling block is statically dead-code
    eliminated at pipeline compile time (`0` texture taps, `0.00 ms` overhead).
- Extend `apps/web/src/fauna/fauna-models.ts` with optional additive `skin?: { normalBc, mrBc, normalFallback, mrFallback }` fields on `FaunaModelOverrideEntry` (backwards-compatible with
  existing manifests lacking `skin`) so `FaunaModelsBridge` lazily fetches both Meshopt GLBs and
  format-matched BC5/PNG skin pairs only when `?flags=fauna` triggers `ensureLoaded()`.

---

### 3.3 Alien Flora Frond / Leaf Alpha-Relief Cards (Catalog Spec; Deferred to Wave 40)

To prepare the next visual step cleanly without widening Wave 39 scope, the same offline
`from-height.ts` pipeline extends naturally to colour-free alien foliage cards matching
`@arcward/content/src/life/plant-species/*.json`:

| Card ID | Plant Species Target | Channels (`normal.ktx2` + `at.ktx2`, `512x512` BC5 ZLIB) | Nano Banana 3 Prompt Direction (+ Neutral Orthographic Suffix) |
| --- | --- | --- | --- |
| `crimson-dome-frond` | `crimson-dome`, `sunburst-crown` | `normal.xy` = branching vein ridges; `at.r` = SDF/alpha cutout mask; `at.g` = backlit subsurface transmission thickness | `Broad ribbed alien umbrella-canopy leaf frond cluster with prominent bifurcating central veins and scalloped lobe margins against pure black background.` |
| `orchid-spire-petal` | `orchid-spire`, `meadow-bloom` | Same colour-free BC5 pair | `Elongated translucent fluted alien spire-frond bracts arranged in radial fan with fine parallel venation against pure black background.` |
| `turquoise-frond-fan` | `turquoise-frond`, `scarlet-fern` | Same colour-free BC5 pair | `Pinnate alien fern-palm fan of crisp serrated sub-leaflets with raised rachis midribs against pure black background.` |
| `mirror-willow-ribbon` | `mirror-willow`, `salt-sedge` | Same colour-free BC5 pair | `Pendulous narrow willow-like alien ribbon blades with subtle longitudinal keel ridges against pure black background.` |

**Rendering boundary (Wave 40):** Leaf cards remain colour-free and are tinted by `SpeciesColor.leafA` /
`leafB` / `autumn` (`packages/render/src/trees/trees.wgsl`) + seasonal `seasonTurnTint` (`62`).
Distant LOD1/impostor draws retain the discard-free `fsOpaque` path (`early-Z` preserved); only
close-range LOD0 frond clusters and groundcover cards sample the alpha-relief card array.

---

## 4. `AGENTS.md` Rule 5 Provenance Standard

Every Nano Banana 3 generated terrain surface (`assets/surfaces/sources/<id>/`) and fauna skin
(`assets/models/fauna/<plan>/`) MUST commit two provenance files alongside packed outputs:

1. **`prompt.json`** (machine-validated JSON):
   ```json
   {
     "id": "builder-alloy-plate",
     "kind": "surface",
     "generatorModel": "nano-banana-3",
     "generatedDate": "2026-12-13",
     "licence": "CC0-1.0",
     "prompt": "<verbatim prompt including Global Technical Suffix>",
     "sourceSha256": "<64-hex SHA-256 of raw input plate>",
     "resolution": [2048, 2048],
     "converter": {
       "tool": "tools/surfaces/from-height.ts",
       "normalStrength": 3.2,
       "heightInvert": false,
       "repairSeam": false,
       "roughnessProfile": {
         "baseRoughness": 0.28,
         "cavityBoost": 0.38,
         "slopeRoughen": 0.14,
         "microDetailWeight": 0.06,
         "minRoughness": 0.18,
         "maxRoughness": 0.72
       }
     },
     "seamlessMetrics": {
       "seamRatioH": 1.08,
       "seamRatioV": 1.11,
       "crossEnergyRatio": 1.14,
       "tiltMagnitude": 0.012
     }
   }
   ```
2. **`SOURCE.md`** (human-readable provenance matching `assets/surfaces/README.md` and
   `tools/check/src/models.ts` rules): records `Id`, `Category`/`Plan`, `Source` (`Nano Banana 3`
   + `prompt.json`), `Licence: CC0-1.0`, `SourceSha256`, `SeamlessMetrics`, and the exact single-line
   `Command:` to reproduce the packed bytes deterministically.

---

## 5. Deferred Tier-1: Optional Server-Side R2 World-Skinning

Once Tier-0 offline assets and Cloudflare R2 public media offload (`docs/design/68-r2-media-and-sourcemaps.md`,
`arcward-media` at `assets.arcward.app`) are live and verified, an optional future **Tier-1**
experiment may allow curated per-world themed detail packs to be generated asynchronously off-path
and cached permanently by content hash in R2 (`surfaces/<sha256>/...`). Tier-1 is explicitly
deferred: it must never block boot, must degrade silently to Tier-0 offline packs when offline or
disabled, and requires a separate accepted decision record before implementation.

---

## 6. Performance, Transfer & GPU Budgets (Wave 39)

| Metric | Target Budget | Verification Gate |
| --- | --- | --- |
| Bare `/` cold-boot JS & eager requests | `+0 B` JS, `+0` requests | `pnpm check --strict` (`bundle-budget.ts`) |
| Converter determinism (`from-height.ts`) | Byte-identical output across repeated runs; `< 2.5 s` per 2K plate (10x test guard per Rule 9) | `tools/surfaces/from-height.test.ts` |
| Seamlessness gate | `seamRatioH <= 1.35`, `seamRatioV <= 1.35`, `crossEnergyRatio <= 1.50`, `\|mean(nx,ny)\| <= 0.03` | `from-height.ts` + `pack.ts --verify` |
| Per-surface packed size | `<= 850 KB` (1K BC5 / FB), `<= 3.20 MB` (2K BC5 / FB); `normalPsnr2kDb >= 28 dB` | `tools/surfaces/pack.ts --verify` |
| Active-province initial surface transfer | `<= 4.5 MB` (1K BC5) / `<= 16.0 MB` (2K BC5) via province-scoped streaming | `packages/render/src/terrain/materials/materials.test.ts` |
| Terrain pass GPU time (`34-rendering-pipeline.md`) | `<= 1.8 ms` laptop / `<= 2.2 ms` hero (0 extra taps/fragment) | `pnpm bench --gpu-check` (Metal 3) |
| Fauna pack total transfer (5 Meshopt GLBs + 5 skins + fallbacks) | `<= 2.50 MB` total, lazy-loaded only under `?flags=fauna`; `<= 8 ms` GLB decode (`BUDGETS.modelLoadMs`) | `tools/models/src/fauna-skins.test.ts`, `tools/check` |
| Fauna pass GPU delta | `+ <= 0.15 ms` @ LOD0/LOD1; `0.00 ms` @ LOD2 (`FAUNA_IS_FAR` folded out); `0` per-frame allocations | `pnpm bench --gpu-check` + `packages/render/workbench/fauna.html` |

---

## 7. Wave 39 Sharded Implementation Plan

All three tasks have strictly disjoint `owns` lists and zero `@arcward/core` contract edits:

1. **`#5646` — `surfaces-nano-banana-pbr-converter`** (`docs/tasks/surfaces-nano-banana-pbr-converter.md`, Wave 39, `size-M`, ready immediately):
   - Builds `tools/surfaces/from-height.ts` + tests, extends `tools/surfaces/catalog.ts` & `pack.ts`
     with `LocalHeightSource`, per-surface caps, and optional `alien-catalog.ts` discovery.
2. **`#5647` — `surfaces-alien-ring-native-pack`** (`docs/tasks/surfaces-alien-ring-native-pack.md`, Wave 39, `size-M`, depends on `#5646`):
   - Generates & packs the 6 alien surfaces into `assets/surfaces/` via `tools/surfaces/alien-catalog.ts`,
     expands `SURFACE_META_SLOTS` (`16 -> 32`) across `packages/render/src/terrain/`, wires province
     mappings & active-province lazy streaming, and verifies real-GPU screenshots & budgets.
3. **`#5648` — `models-fauna-nano-banana-skins`** (`docs/tasks/models-fauna-nano-banana-skins.md`, Wave 39, `size-M`, depends on `#5646`; builds on merged `#5450`):
   - Generates tintable BC5 KTX2 UV skins + Meshopt-compressed colour-free GLBs for all 5 fauna
     archetypes (`grazer`, `glider`, `burrower`, `shoaler`, `construct`) in `tools/models/` &
     `assets/models/fauna/`, adds fauna validator support in `tools/check/src/models.ts`, wires lazy
     `@group(3)` derivative-TBN skin shading + Meshopt decoding in `packages/render/src/fauna/` and
     `apps/web/src/fauna/fauna-models.ts`, and verifies before/after workbench parity & Metal 3 timing.
