# 2026-12-13 — `models-fauna-nano-banana-skins` (`#5648`, Wave 39)

- **Tool / Model:** `[antigravity gemini-4-neon]`
- **Task:** `docs/tasks/models-fauna-nano-banana-skins.md` (`#5648`)
- **Design:** `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§3.2, §4)
- **Branch:** `antigravity/feat-5648-models-fauna-nano-banana-skins`

## Summary of Changes

1. **Offline Colour-Free Fauna UV Skin Packer (`tools/models/src/fauna-skin-codec.ts`, `tools/models/src/fauna-skins.ts`, `tools/models/src/fauna-skins.test.ts`):**
   - Implemented self-contained Node-only height-to-PBR conversion, toroidal macro-detrending, seamlessness measurement & optional multi-band seam repair, multi-scale Scharr OpenGL `+Y` normal extraction, meso-scale colour-free accent/cavity mask + linear roughness synthesis, 4-tier RDO BC5 encoder (10 mips, 3D-renormalized normal mipmaps), ZLIB KTX 2.0 container writer (`VK_FORMAT_BC5_UNORM_BLOCK`, `KTX_SS_ZLIB=3`), and 256×256 RGB8 PNG fallback encoder.
   - Kept both new modules under `MAX_SOURCE_LOC = 600` (`fauna-skin-codec.ts`: `595` LOC, `fauna-skins.ts`: `592` LOC) and left `tools/models/src/fauna-import.ts` untouched at `1214/1214` LOC.
   - Added a 1-line surgical guard in `tools/models/src/manifest.ts` (`692/692` LOC unchanged) so `pnpm models check` skips the top-level `assets/models/fauna/` directory (which carries its own `manifest.json`).
2. **Committed Fauna Asset Pack (`assets/models/fauna/**`):**
   - Packed all 5 canonical ring-native fauna archetypes (`grazer`, `glider`, `shoaler`, `burrower`, `construct`) as Meshopt-compressed colour-free 3-LOD `.glb` overrides (`EXT_meshopt_compression`, `0.00e+0 m` lossless position error, zero embedded `materials`/`textures`/`images`/`samplers`) paired with 512×512 BC5 KTX2 (`normal`, `mr`) + 256×256 RGB8 PNG fallback skins and full `AGENTS.md` Rule 5 `SOURCE.md` + `prompt.json` provenance.
   - Combined binary footprint: **`2,062.2 KB` (`2.01 MB`) <= `2.50 MB` (`2,500 KB`)** budget.
3. **Repository Validator (`tools/check/src/models.ts`, `tools/check/src/models.test.ts`):**
   - Scoped non-fauna `walkGlbDirs` to skip top-level `fauna/` and added exported `checkFaunaModels(root)` invoked by `checkModels(root)` (`597/600` LOC).
   - Validates `assets/models/fauna/manifest.json`, colour-free GLBs, 3 LODs within `MODEL_CHECK_LIMITS.prop`, `SOURCE.md` + `prompt.json` provenance, KTX2/PNG binary headers, per-file byte caps, SHA-256 checksums, and total pack `<= 2.50 MB`.
4. **Runtime WebGPU Fauna Skins & Meshopt Decoding (`packages/render/src/fauna/`):**
   - Created `packages/render/src/fauna/skins.ts` (`570/600` LOC): `createFaunaSkinLibrary(device, opts)` managing two 5-layer `texture_2d_array<f32>` arrays (`faunaSkinNormalTex`, `faunaSkinMrTex`) initialized synchronously on frame 0 to `1x1` neutral placeholders (`normal=(128,128,255)`, `mr=(0,128,0)`, residency mask `0`), upgrading lazily to `bc5-rg-unorm` KTX2 (`parseKtx2Bc5`) or `rgba8unorm` PNG mip chains with 3D normal renormalization and safe retired-texture flushing.
   - Updated `packages/render/src/fauna/glb-override.ts` to decode via `decodeRuntimeGlb` (`../models/glb-decoder.ts`) so `EXT_meshopt_compression` GLBs decode transparently within `BUDGETS.modelLoadMs` (`8 ms`), and aligned `packages/render/src/models/glb-wasm.test.ts` to use `decodeRuntimeGlb` across `assets/models/**/*.glb`.
   - Updated `packages/render/src/fauna/fauna.wgsl` and `packages/render/src/fauna/pass.ts` (`943/956` LOC): bound `@group(3)` skin library with `0` per-frame CPU allocations; evaluated `dpdx`/`dpdy` screen-space derivative cotangent TBN strictly inside uniform `if (!FAUNA_IS_FAR)` + `textureSampleGrad` (100% WebGPU uniformity compliant, zero vertex-stride growth beyond `FAUNA_VERTEX_BYTES = 48`, statically dead-code eliminated on `FAUNA_IS_FAR` LOD2 `>= 90 m`, preserving `MAT_EYE`, `MAT_HORN`, `MAT_EMISSIVE`, `MAT_TRIM`, backlit SSS, and dusk bioluminescence).
5. **Lazy Web Loader (`apps/web/src/fauna/fauna-models.ts`, `apps/web/src/fauna/fauna-models.test.ts`):**
   - Added backwards-compatible optional `skin` manifest parsing, security-hardened `resolveSafeFaunaSkinUrl` (allowing only clean relative `.ktx2`/`.png` under base URL; rejecting traversal, schemes, backslashes, queries, fragments, and wrong extensions), and lazy format-matched (`preferBc5`) streaming with silent `404` fallback (`+0 B` cold boot on bare `/`).

## Measured Pack Breakdown & Performance

| Plan | Meshopt GLB | BC5 Normal (512, 10 mips) | BC5 MR (512, 10 mips) | PNG Fallbacks (256 N / MR) | Seam `(H, V)` / Tilt | Meshopt Decode (norm) |
| --- | --- | --- | --- | --- | --- | --- |
| `burrower` | `35.7 KB` | `119.7 KB` (`28.61 dB`) | `76.7 KB` (`32.01 dB`) | `148.0 KB` / `94.0 KB` | `(0.5502, 0.8315)` / `0.0033` | `0.90 ms` (`0.90 ms`) |
| `construct` | `36.6 KB` | `84.0 KB` (`30.41 dB`) | `48.5 KB` (`33.98 dB`) | `120.5 KB` / `74.5 KB` | `(0.3661, 0.3269)` / `0.0004` | `0.72 ms` (`0.72 ms`) |
| `glider` | `21.5 KB` | `112.2 KB` (`29.44 dB`) | `66.1 KB` (`33.30 dB`) | `136.4 KB` / `78.1 KB` | `(1.0427, 0.8840)` / `0.0025` | `0.39 ms` (`0.39 ms`) |
| `grazer` | `37.7 KB` | `142.9 KB` (`26.88 dB`) | `50.6 KB` (`35.04 dB`) | `144.6 KB` / `72.9 KB` | `(0.9030, 0.8148)` / `0.0018` (`repaired`) | `2.33 ms` (`2.11 ms`) |
| `shoaler` | `23.7 KB` | `83.5 KB` (`29.90 dB`) | `49.4 KB` (`32.85 dB`) | `131.5 KB` / `72.8 KB` | `(1.0806, 1.2531)` / `0.0022` | `0.41 ms` (`0.41 ms`) |

- **Total pack footprint:** `2,062.2 KB` (`2.01 MB`, budget `<= 2.50 MB`).
- **Max Meshopt vertex position error:** `0.00e+0 m` (budget `<= 1e-5 m`).
- **Max BC5 normal size:** `142.9 KB` (budget `<= 160 KB`); **Max BC5 MR size:** `76.7 KB` (budget `<= 90 KB`).
- **Max Meshopt GLB decode time:** `2.33 ms` raw / `2.11 ms` normalised (budget `<= 8.0 ms`).

## Part-1 Verification (Node / Typecheck / Lint / Repo Checks — Zero Chromium)

- `pnpm --filter @arcward/tool-models typecheck && lint && test`: PASS (`82/82` files, `524/524` tests).
- `pnpm --filter @arcward/tool-check typecheck && lint && test:node`: PASS (`21/21` files, `171/171` tests, including full live-repo `runAll` with all ratchets).
- `pnpm --filter @arcward/render typecheck && lint && test:node`: PASS (`329/329` files, `2379/2379` tests).
- `pnpm --filter @arcward/web typecheck && lint && test:node && build`: PASS (`403/403` files, `2357/2357` tests; `bundle-budget` cold-boot ratchet green, `+0 B` cold boot).
- `pnpm models check`: PASS (`150` non-fauna models cleanly validated alongside `checkFaunaModels` on `assets/models/fauna/`).

## Part-2 Apple Metal 3 & Chromium Verification (`[antigravity gemini-flash-next]`)

- Merged latest `origin/main` cleanly (`421627969`+).
- `env -u CI pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/fauna/pass.browser.test.ts`: **`3/3` passed (`2.04 s`, `apple · metal-3`, `software=false`, `f16=true`)**:
  - `512 fauna render.frame CPU`: `0.2100 ms` (normalised `0.2100 ms`, `drawn=174`, `calls=12`)
  - `gpu.fauna laptop (1920x1080, drawn=171, calls=11)`: `p50=0.1313 ms`, `p95=0.1357 ms`, `max=0.1357 ms (n=16)` (well inside `0.45 ms` frame pass budget and flat vs pre-change `0.1315 ms` baseline)
  - `gpu.fauna hero (2560x1440, drawn=317, calls=11)`: `p50=0.1747 ms`, `p95=0.1925 ms`, `max=0.1925 ms (n=16)` (`+0.0009 ms` vs pre-change `0.1738 ms` baseline, `<= +0.15 ms` budget)
- `env -u CI pnpm --filter @arcward/render exec vitest run --project node src/models/glb-wasm.test.ts`: `5/5` passed (`1.15 s`, `plinth-1` `0.061 ms` raw / `0.056 ms` norm).
- `pnpm models check`: `150` non-fauna models passed cleanly.

### Remaining Under `needs-gpu-check`

- Standalone `pnpm bench --gpu-check` isolated 50-creature LOD0/LOD1 vs LOD2 (`>= 90 m`) comparison and before/after visual comparison screenshots in `packages/render/workbench/fauna.html` / `?flags=fauna` across all 5 archetypes under golden-hour & dusk bioluminescence.
