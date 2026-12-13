# 2026-12-13 — Wave 40 Pillar 2B (`#5677`): Alien Flora Frond Relief Cards, Canopy Archetypes & Province Mutations

- **Tool / Model:** `[antigravity gemini-4-neon]` -> `[antigravity gemini-4-neon-high]` -> `[antigravity gemini-4-hydrogen]` (post-`#5647`/`#5673` integration & Part-2 readiness)
- **Task:** `docs/tasks/render-trees-procedural-canopies-and-fronds.md` (`#5677`)
- **Branch:** `antigravity/feat-5677-render-trees-procedural-canopies-and-fronds`
- **Status:** Integrated onto `origin/main` (`#5647` 19-surface manifest & `#5673` `FloraGrammar`/`RingProvinceMutation` live, `Closes #5677`). All local mirrors replaced with Layer-6-compliant structural contracts (`FloraGrammarInput`, `RingProvinceMutation`), `TreesPass` (`2759 <= 2782` LOC), `trees.wgsl`, `palette.ts`, and `provinces.ts` (`590 <= 600` LOC) wired cleanly; ready for Part-1 delta verification and `[chromium-slot]` browser/Metal 3 checks.

## What was built

1. **Offline Colour-Free Frond Alpha-Relief Packer (`tools/surfaces/flora-fronds.ts` — 452 LOC, `tools/surfaces/flora-fronds-catalog.ts` — 280 LOC, `tools/surfaces/flora-fronds.test.ts`):**
   - Strips source plates to Rec. 709 linear luminance, computes an exact `O(N^2)` Felzenszwalb-Huttenlocher 2D Euclidean signed-distance-field cutout (`at.r`, `0.5` iso-contour at the silhouette edge), derives vein-thickness-modulated backlit subsurface transmission (`at.g`), extracts clamped 2-octave Scharr OpenGL `+Y` branching vein normals (`normal.rg`), and encodes `512x512` 10-mip ZLIB-supercompressed BC5 KTX2 files plus `256x256` RGB8 PNG fallbacks and complete `AGENTS.md` Rule 5 provenance (`prompt.json`, `SOURCE.md`, `manifest.json`).
2. **Packed Colour-Free Nano Banana 3 Frond Library (`assets/flora/fronds/**`):**
   - All 4 Design 71 §3.3 alien frond cards packed and verified (`941,281 B` combined across all 16 files — **21.6% under** the `1,200,000 B` budget; BC5 KTX2 GPU payload alone is `511,677 B` / `499.7 KB`):

| Card ID | Coverage | Mean Trans. | Normal / AT PSNR | BC5 KTX2 (512², 10 mips) | PNG Fallback (256²) | Card Total (<= 300 KB) |
| --- | --- | --- | --- | --- | --- | --- |
| `crimson-dome-frond` | `0.5415` | `0.5059` | `32.76` / `37.07` dB | `69,403` + `72,696` = `142,099` B | `79,510` + `56,004` = `135,514` B | `277,613` B |
| `orchid-spire-petal` | `0.2597` | `0.6527` | `35.05` / `38.18` dB | `38,841` + `58,443` = `97,284` B | `44,402` + `41,674` = `86,076` B | `183,360` B |
| `turquoise-frond-fan` | `0.3078` | `0.5233` | `31.08` / `35.46` dB | `84,451` + `82,428` = `166,879` B | `66,347` + `58,398` = `124,745` B | `291,624` B |
| `mirror-willow-ribbon` | `0.1908` | `0.5464` | `33.63` / `37.05` dB | `44,764` + `60,651` = `105,415` B | `43,567` + `39,702` = `83,269` B | `188,684` B |
| **Total** | — | — | — | **`511,677` B** | **`429,604` B** | **`941,281` B** |

3. **Alien Canopy Archetypes & Frond GPU Library (`packages/render/src/trees/canopy-archetypes.ts` — 255 LOC, `packages/render/src/trees/frond-cards.ts` — 479 LOC + unit tests):**
   - Defines all 5 `ALIEN_CANOPY_ARCHETYPES` render profiles (`ribbed-dome`, `spiral-spire`, `lantern-bough`, `terraced-fungal-shelf`, `crystal-reed-cluster`), deterministic species -> frond card layer resolution, `packFloraGrammarPalette` (zero-allocation ring star-spectrum palette + dusk lantern-bough glow packing), `createFrondCardLibrary` (frame-0 neutral `1x1`/`4x4` placeholders for `+0 B` bare `/` cold boot, safe relative URL validation, prototype-safe manifest parsing, zero-WASM BC5 KTX2 + RGBA8 fallback uploaders), and WebGPU-uniformity-compliant `FROND_CARD_LOD0_WGSL` keeping LOD1/impostor draws discard-free.
4. **Ring-Seeded 19-Surface Province Mutations (`packages/render/src/terrain/materials/province-mutations.ts` — 252 LOC + unit tests):**
   - Pure sibling module mapping all 19 terrain PBR surfaces (`0..18`, with deterministic terrestrial `[0..12]` fallback while pre-`#5647` 13-layer mode is active), modulating strata spacing/strength/tints, wetness/roughness bias, tile scale, far-forest canopy colour, and province fog hue shifts (`enabled: false` clean A/B bypass; zero new URL flags, keeping `MAX_DEFAULT_ON_FLAGS = 69` unchanged).

## Verification (Part 1 — Node / Strict Non-Browser Checks)

- `pnpm --filter @arcward/tool-surfaces typecheck` & `test`: PASS (all `flora-fronds.test.ts` + `pack.test.ts` suites, verifying all 4 committed Nano Banana 3 frond cards' SHA-256 digests, KTX2/PNG headers, budgets, and Rule 5 provenance).
- `pnpm --filter @arcward/render typecheck` & targeted Vitest (`canopy-archetypes.test.ts`, `frond-cards.test.ts`, `province-mutations.test.ts`, `materials.test.ts`): 27/27 PASS.
- `TURBO_FORCE=true pnpm check --strict --browser=none`: PASS (all repo checks including `dead-code`, `layers`, `imports`, `determinism`, `wgsl`, `exports`, `ip-hygiene`, `pr-quality-guards`, `ratchets`; all affected Turbo `typecheck`, `lint`, `test:node`, `build` tasks across `@arcward/tool-surfaces`, `@arcward/render`, `@arcward/web`; and post-build `bundle-budget` ratchet). Un-exported 7 unused internal helper symbols in `tools/surfaces/flora-fronds*.ts` to keep `dead-code` green.

## Post-`#5647` & `#5673` Integration (`[antigravity gemini-4-hydrogen]`)

- **Structural Un-mirroring (Layer 6 boundary preserved per `packages/render/AGENTS.md`):**
  - Replaced `FloraGrammarMirror` with `FloraGrammarInput` in `packages/render/src/trees/canopy-archetypes.ts` (`405 <= 600` LOC), fixing `canopyAspect -> canopyAspectRatio` so `@arcward/worldgen`'s `FloraGrammar` assigns directly, and added `syncTreeSpeciesPalettes`.
  - Updated `packages/render/src/trees/palette.ts` (`90 <= 600` LOC) so `packSpeciesPalette` accepts optional `grammars` overrides while preserving exact default `@arcward/content` outputs.
  - Replaced `RingProvinceMutationMirror` and hardcoded surface list with `RingProvinceMutation` and `SURFACE_IDS` (`19` layers `0..18`) in `packages/render/src/terrain/materials/province-mutations.ts` (`226 <= 600` LOC), consuming `paletteOffsetDelta` and wiring all 19 surfaces into `ProvinceSurfaceSet.layers` & `snowLayer` (preserving safe `13`-layer fallback when requested).
- **`TreesPass`, `trees.wgsl`, `frond-cards.ts`, & `provinces.ts` Wiring:**
  - Moved LOD0 frond bindings to `@group(0) @binding(6..10)` in `packages/render/src/trees/frond-cards.ts` (`581 <= 600` LOC) so all 4 render pass bind-group slots (`@group(0)` mesh+fronds, `@group(1)` bucket, `@group(2)` shadows, `@group(3)` ambient) fit within WebGPU `maxBindGroups = 4`, added `generation` tracking on texture resize, repeat UV sampler addressing, `createTreeMeshBindGroup*`, and `startFrondCardStreaming`.
  - Updated `packages/render/src/trees/trees.wgsl` and `packages/render/src/trees/pass.ts` (`2759 <= 2782` LOC frozen cap) to sample `sampleFrondCardLod0` strictly under WebGPU-uniform `(bucket.ids.x & 64u) == 0u` BEFORE any `discard;` (`fs`, `fsPrepassFade`) while keeping Band 1 LOD1 (`(bucket.ids.x & 64u) != 0u`), `fsOpaque`, `fsPrepassOpaque`, and impostors completely discard-free with `0` frond taps. Added `TreePassOptions.{floraGrammars, frondStreaming}` and `setFloraGrammars(...)` with frame-0 `+0 B` placeholder boot and lazy post-frame-0 streaming.
  - Wired `applyRingProvinceMutation` cleanly into `packages/render/src/terrain/materials/provinces.ts` (`590 <= 600` LOC) via `BuildProvinceSurfaceOptions.{mutation, provinceMutations}` (`provinceMutations: false` A/B bypass).
- **Off-GPU Strict Check (`--browser=none`, ZERO Chromium):** `@arcward/tool-surfaces` PASS, `@arcward/render` `typecheck` + `test:node` PASS, `node tools/check/src/cli.ts` `22/22` PASS; running full `pnpm check --strict --browser=none` ahead of Part-1 delta audit and `[chromium-slot]`.
