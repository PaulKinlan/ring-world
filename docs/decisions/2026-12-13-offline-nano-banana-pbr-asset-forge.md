# Offline Nano Banana 3 PBR Asset Forge (Wave 39)

- Status: accepted
- Date: 2026-12-13
- Decided by: Paul (2026-12-13)

## Context

Arcward's hybrid terrain material library (`assets/surfaces/`, decision `2026-12-08-hybrid-surface-textures`)
currently ships 13 terrestrial CC0 photogrammetry scans from Poly Haven and ambientCG (`rock-layered`,
`rock-broken`, `rock-smooth`, `scree`, `sand`, `dry-soil`, `wet-mud`, `moss`, `bark-furrowed`,
`bark-smooth`, `ice`, `salt-crust`, `pebbles`), packed by `tools/surfaces/pack.ts` into colour-free
`BC5 KTX2` (`bc5-rg-unorm`, ZLIB supercompressed, zero WASM decoder) plus RGB8 PNG fallbacks
(`9.63 MB` / `12.00 MB` at 1K BC5; `37.77 MB` / `40.00 MB` at 2K BC5).

While Earth photogrammetry anchors realistic stone, sand, and soil, three visual pillars of Arcward
need distinctly non-terrestrial, engineered, and biological micro-relief that no terrestrial scan
library provides:

1. **Alien ring biomes & Builder megastructure surfaces (`docs/design/15-province-themes.md`):**
   Machined Builder alloy hull plates (`materialId === 5u` foundation exposures and Machine Coast),
   cellular xenomoss lattices, hexagonal columnar basalt spires, incised geometric monolith reliefs,
   waxy calcified chitin strata, and tessellated alien bark plates.
2. **Ring-native fauna micro-detail (`packages/render/src/fauna/`, `tools/models/src/fauna-import.ts`):**
   Close-range surface detail on the 5 canonical body plans (`grazer`, `glider`, `shoaler`,
   `burrower`, `construct`) is currently synthesized solely from scalar `faunaNoise2` and trig
   expressions in `packages/render/src/fauna/fauna.wgsl`, and `assets/models/fauna/` currently
   contains zero authored Meshopt GLB overrides or UV micro-detail skins.
3. **Alien flora frond/leaf silhouette & vein relief (`packages/render/src/trees/`, `@arcward/content`):**
   Close-up foliage cards currently shade vertex-lit geometry without colour-free vein normal or
   transmission thickness maps (cataloged in Design 71 for follow-up Wave 40).

Evaluating generative texture workflows (Nano Banana 3) against Arcward's architecture: invoking
generative image models live per player at runtime would add per-player API spend, multi-second
generation latency, network fragility, non-deterministic pixels across sessions, and break Tier-0
offline-first guarantees (`docs/design/65-client-first-layering-and-transport.md`).

## Decision

Paul approved building the **Offline Nano Banana 3 PBR Asset Forge first** under Design 71
(`docs/design/71-offline-nano-banana-pbr-asset-forge.md`):

1. **100% offline build/authoring-time generation (`$0`/player, `0 ms` runtime generation latency,
   deterministic & offline-capable):**
   - Run Nano Banana 3 offline inside `tools/surfaces/` and `tools/models/` to author square
     seamless orthographic relief plates and fauna UV detail sheets.
   - Strip all baked colour before GPU packing; every pixel's colour remains driven per ring seed,
     province palette, ring strangeness, and species tint inside WGSL shaders
     (`docs/decisions/2026-12-08-hybrid-surface-textures.md`).
2. **Deterministic height/relief -> colour-free `BC5 KTX2` surface pipeline (`tools/surfaces/from-height.ts`):**
   - Verify toroidal seamlessness (boundary gradient ratio + rolled 2D spectral axis-energy ratio +
     illumination detrending) before extracting linear greyscale height, multi-scale Scharr/Sobel
     OpenGL `+Y` tangent-space normals (`normal.xy`), and cavity/slope-aware linear roughness.
   - Reuse the existing zero-WASM-decoder `BC5 KTX2` (ZLIB) + RGB8 PNG fallback encoder in
     `tools/surfaces/pack.ts` with zero new npm dependencies (`AGENTS.md` Rule 10).
   - Ship an initial pack of **6 colour-free ring-native alien surfaces** (`builder-alloy-plate`,
     `xenomoss-lattice`, `columnar-basalt`, `monolith-relief`, `chitin-strata`, `alien-bark-plated`)
     at layers `13..18` alongside the 13 terrestrial scans (`SURFACE_META_SLOTS`: `16 -> 32`), paired
     with active-province-scoped lazy streaming so initial per-player terrain surface transfers drop
     below `4.5 MB` (1K BC5) / `16.0 MB` (2K BC5).
3. **Colour-free Meshopt fauna GLBs + tintable `BC5 KTX2` UV skins (`tools/models/` & `assets/models/fauna/`):**
   - Preserve the strict colour-free, texture-free `.glb` invariant (`MODEL_VERTEX_LAYOUT` stride 24,
     zero embedded glTF `materials`/`textures`/`images`/`samplers` per `tools/check/src/models.ts`),
     compressed with `EXT_meshopt_compression` (`#5450`).
   - Pair each of the 5 fauna archetypes (`grazer`, `glider`, `burrower`, `shoaler`, `construct`)
     with compact colour-free `BC5 KTX2` sidecar UV detail maps (`normal.xy` micro-normal +
     `mask/roughness`, plus RGB8 PNG fallbacks, `<= 2.5 MB` combined total for all 5 archetypes),
     lazily streamed post-first-view (`+0 B` cold boot) and remixed per species in `fauna.wgsl`
     (statically folded out on `FAUNA_IS_FAR` `>= 90 m`).
4. **Full `AGENTS.md` Rule 5 provenance & original IP hygiene:**
   - Every generated asset sits beside `SOURCE.md` and `prompt.json` recording verbatim Nano Banana 3
     prompt, model version, SHA-256 input digest, conversion parameters, seamlessness metrics, and
     deterministic re-pack command.
5. **Deferred optional Tier-1 (explicitly out of scope for Wave 39):**
   - Server-side per-world custom texture generation cached in Cloudflare R2 (`docs/design/68-r2-media-and-sourcemaps.md`)
     is deferred as a future optional Tier-1 layer only after Tier-0 offline assets and R2 static
     media offload are validated.

### Wave 39 Task Sharding (Strictly Disjoint `owns`)

| Issue | Task ID | Size | Package | Depends on |
| --- | --- | --- | --- | --- |
| `#5646` | `surfaces-nano-banana-pbr-converter` | M | `tools/surfaces` | none |
| `#5647` | `surfaces-alien-ring-native-pack` | M | `packages/render` | `#5646` (`surfaces-nano-banana-pbr-converter`) |
| `#5648` | `models-fauna-nano-banana-skins` | M | `tools/models` | `#5646` (`surfaces-nano-banana-pbr-converter`); builds on `#5450` (merged) |

## Consequences

- **Zero per-player generation cost & deterministic offline worlds:** Every ring seed renders
  identically online or offline with `$0` API cost, `0 ms` inference wait, and `+0 B` cold-boot JS
  on bare `/`.
- **Uniform & budget calibration required for 19 terrain surfaces:** Appending 6 alien layers to
  the 13 existing surfaces raises `SURFACE_META_SLOTS` from `16` to `32` (`SURFACE_UNIFORMS_BYTES`:
  `464 B -> 720 B`) in `packages/render/src/terrain/materials/` and `terrain-material.wgsl`, enforces
  per-surface byte caps (`<= 850 KB` 1K BC5 / `<= 3.20 MB` 2K BC5), scales whole-library manifest
  caps (`16 MB` 1K / `56 MB` 2K), and switches `SurfaceLibrary` to active-province-scoped streaming
  so actual per-session transfers shrink compared to eager 13-surface streaming (`9.63 MB -> <= 4.5 MB`
  at 1K; `37.77 MB -> <= 16.0 MB` at 2K).
- **God-file ratchets respected:** Existing capped files (`tools/surfaces/pack.ts` at 1231 LOC,
  `packages/render/src/terrain/materials/library.ts` at 808 LOC, `tools/models/src/fauna-import.ts`
  at 1214 LOC, `packages/render/src/fauna/pass.ts` at 956 LOC) stay at or under their allowlist
  ceilings by placing new converter, streaming, and skin-loading logic in dedicated sibling modules
  (`<= 600` LOC each).
- **Zero `@arcward/core` contract churn:** All three Wave 39 tasks stay strictly outside
  `packages/core`.
- **Fauna asset validator alignment:** `tools/check/src/models.ts` gains dedicated validation for
  `assets/models/fauna/manifest.json` (colour-free Meshopt GLBs + sidecar BC5 skin digests + Rule 5
  `SOURCE.md`) while keeping existing `prop`/`ruin`/`station`/`craft` checks intact.
