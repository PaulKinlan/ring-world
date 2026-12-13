---
id: surfaces-nano-banana-pbr-converter
title: "Offline Nano Banana 3 height/relief-to-PBR converter, seamlessness verifier, and local-source support in tools/surfaces"
milestone: M4
wave: 39
package: tools/surfaces
owns:
  - tools/surfaces/from-height.ts
  - tools/surfaces/from-height.test.ts
  - tools/surfaces/catalog.ts
  - tools/surfaces/pack.ts
  - tools/surfaces/pack.test.ts
  - tools/surfaces/src/index.ts
depends_on: []
critical_path: true
size: M
design: [71-offline-nano-banana-pbr-asset-forge.md, 33-visual-target.md, 34-rendering-pipeline.md, 09-parallel-development.md]
---

## Goal

Build the deterministic offline converter (`tools/surfaces/from-height.ts`) that transforms square seamless Nano Banana 3 orthographic relief plates into colour-free greyscale linear height, multi-scale Scharr OpenGL `+Y` tangent-space normal (`normal.xy`), and cavity/slope-aware linear roughness planes, verifies toroidal seamlessness (boundary wrap RMSE ratio + half-tile rolled 2D spectral axis-energy ratio + illumination tilt detrending), and extends `tools/surfaces/catalog.ts` and `tools/surfaces/pack.ts` with `kind: 'local-height'` support, optional `alien-catalog.ts` composition, and per-surface byte budgets while keeping `tools/surfaces/pack.ts <= 1231` LOC (god-file allowlist) and adding zero new npm dependencies (tracked in `#5646`, decision `docs/decisions/2026-12-13-offline-nano-banana-pbr-asset-forge.md`).

## Consumes

- `docs/design/71-offline-nano-banana-pbr-asset-forge.md` (§2 mathematical specification, thresholds, `RoughnessProfile`, `LocalHeightSource`, and byte budgets)
- `tools/surfaces/bc5.ts` (`encodeBc5Mip`, `generateNormalMipChain`, `generateScalarMipChain`, `reconstructNormalZByte`)
- `tools/surfaces/ktx2.ts` (`writeKtx2`, `parseKtx2`, `VK_FORMAT_BC5_UNORM_BLOCK`, `KTX_SS_ZLIB`)
- `tools/surfaces/png.ts` (`writeRgbPng`, `verifyPng`)
- `tools/surfaces/catalog.ts` (`SURFACE_CATALOG`, `SurfaceCatalogEntry`) and `tools/surfaces/pack.ts` (`packSurfacePlanes`, `packLibrary`, `verifyPackedLibrary`, `sha256Hex`)

## Produces

- `tools/surfaces/from-height.ts` (`<= 600` LOC, zero external npm dependencies; uses Node `>= 22.18` built-ins + existing `ffmpeg` CLI):
  - `RoughnessProfile`, `SeamlessMetrics`, `FromHeightOptions`, `DerivedSurfacePlanes`
  - `stripColorToLinearLuminance(rgb24: Uint8Array, size: number): Float32Array` — Rec. 709 sRGB-to-linear luminance extraction (`0.2126 R + 0.7152 G + 0.0722 B`, strictly colour-free)
  - `detrendToroidalLuminance(luma: Float32Array, size: number): { detrended: Float32Array; rawTilt: number; postTilt: number }` — linear plane fit + separable toroidal Gaussian envelope subtraction (`sigma = size / 10`)
  - `verifySeamlessness(plane: Float32Array, size: number): SeamlessMetrics` — boundary wrap RMSE ratios (`seamRatioH <= 1.35`, `seamRatioV <= 1.35`), half-tile rolled 128x128 radix-2 2D FFT spectral cross-energy ratio (`crossEnergyRatio <= 1.50`), and `passed: boolean`
  - `repairToroidalSeam(plane: Float32Array, size: number): Float32Array` — deterministic half-tile offset + raised-cosine multi-band diamond feather (`14%` overlap) for `--repair-seam`
  - `deriveOpenGlNormals(height01: Float32Array, size: number, normalStrength: number, octaveWeights?: readonly [number, number, number]): { normalX: Uint8Array; normalY: Uint8Array; meanNx: number; meanNy: number; steepFraction: number }` — 3-octave toroidal Scharr pyramid emitting OpenGL `+Y` (`nx = -gx * s`, `ny = +gy * s`, unit-normalized, `nz >= 0.05`)
  - `deriveLinearRoughness(height01: Float32Array, size: number, profile: RoughnessProfile, roughnessHint01?: Float32Array): Uint8Array` — toroidal cavity-AO + slope magnitude + profile clamp roughness synthesis
  - `convertRgbPlateToSurfacePlanes(rgb24: Uint8Array, opts: FromHeightOptions): DerivedSurfacePlanes` — pure deterministic end-to-end in-memory converter returning `RawSurfacePlanes` + `SeamlessMetrics` + normal bias stats
  - CLI entry (`node tools/surfaces/from-height.ts --in <plate.png> --out <dir> --size 2048 --normal-strength 3.6 [--repair-seam] [--invert] [--roughness <png>] [--json]`) writing deterministic `height.png`, `normal.png`, `roughness.png`, and metrics JSON
- `tools/surfaces/catalog.ts`:
  - Adds `'Arcward Nano Banana 3'` to `SurfaceProvider` and `LocalHeightSource` (`kind: 'local-height'`) to `SurfaceCatalogEntry['source']`
  - Exports `loadSurfaceCatalog()` composing the 13 terrestrial `SURFACE_CATALOG` entries with optional `tools/surfaces/alien-catalog.ts` via runtime path resolution (`pathToFileURL`, zero `tsc` breakage before Slice 2 adds `alien-catalog.ts`)
- `tools/surfaces/pack.ts` (strictly `<= 1231` LOC god-file cap; delegate local-height decoding/conversion to `from-height.ts`!):
  - Supports `kind: 'local-height'` entries in `verifyCachedSourceInputs` and `packLibrary` (verifying `sourceSha256` + `promptFile` containment via `resolveContainedPath`, converting via `from-height.ts`, and packing via existing `packSurfacePlanes`)
  - Adds per-surface byte caps (`BUDGET_1K_PER_SURFACE_MAX_BYTES = 850_000`, `BUDGET_2K_PER_SURFACE_MAX_BYTES = 3_200_000`) and scales whole-library caps cleanly (`12 MB / 40 MB` for 13 terrestrial entries; `16 MB / 56 MB` once alien entries bring total count `> 13`)
- `tools/surfaces/from-height.test.ts` and extended `tools/surfaces/pack.test.ts` + updated `tools/surfaces/src/index.ts` barrel exports.

## Steps

1. Inspect `tools/surfaces/pack.ts` (note exact `1231`-LOC ceiling in `tools/check/src/ratchets/god-files-allowlist.json`), `tools/surfaces/catalog.ts`, `tools/surfaces/bc5.ts`, and `tools/surfaces/png.ts`.
2. Write unit tests first in `tools/surfaces/from-height.test.ts` covering:
   - Pure colour-stripping parity (different RGB hues with identical Rec. 709 linear luminance produce byte-identical output planes).
   - Seamlessness gate: synthetic periodic trig tile passes (`seamRatio <= 1.35`, `crossEnergyRatio <= 1.50`); step-discontinuous non-tiling ramp fails cleanly; `--repair-seam` reduces discontinuity below pass thresholds.
   - OpenGL `+Y` normal sign convention on synthetic horizontal/vertical height ramps and a raised Gaussian dome (verifying top slope points `+Y`, bottom slope points `-Y`, right slope points `+X`, left slope points `-X`, `|mean(nx, ny)| <= 0.03`, `nz >= 0.35`).
   - Cavity-AO & slope-aware roughness derivation (recessed groove gets higher roughness than flat plateau; values stay inside `[minRoughness, maxRoughness]`).
   - Byte-identical determinism across two full runs and end-to-end `convertRgbPlateToSurfacePlanes` -> `packSurfacePlanes` -> `parseKtx2` + `verifyPng` round-trip.
   - Adversarial input validation: non-power-of-two size, truncated RGB buffer, NaN strength, path traversal (`../`) in `LocalHeightSource.sourcePath` or `promptFile`, and SHA-256 mismatch all throw cleanly.
   - Timing check: synthetic `512x512` conversion completes fast (real budget `< 2.5 s` @ 2K; assert at `10x` in test per `AGENTS.md` Rule 9 and print measured ms).
3. Implement `tools/surfaces/from-height.ts` (`<= 600` LOC), update `tools/surfaces/catalog.ts`, wire `local-height` + per-surface budgets into `tools/surfaces/pack.ts` (staying `<= 1231` LOC), and export public helpers from `tools/surfaces/src/index.ts`.
4. Extend `tools/surfaces/pack.test.ts` to test `local-height` packing and verification in a temp directory plus verify all 13 existing committed surfaces in `assets/surfaces/` still pass `node tools/surfaces/pack.ts --verify --out assets/surfaces` unchanged.
5. Run `pnpm --filter @arcward/tool-surfaces test`, `typecheck`, `lint`, and `TURBO_FORCE=true pnpm check --strict --browser=none`; record timings and PSNR metrics in `docs/log/YYYY-MM-DD-surfaces-nano-banana-pbr-converter.md`.

## Definition of done

- `tools/surfaces/from-height.ts` (`<= 600` LOC) deterministically converts square RGB plates to colour-free height, OpenGL `+Y` multi-scale Scharr normals, and linear roughness with working toroidal seamlessness verification and optional seam repair.
- `tools/surfaces/pack.ts` (`<= 1231` LOC) supports `kind: 'local-height'` catalog entries, enforces per-surface and library byte caps, and continues passing `node tools/surfaces/pack.ts --verify --out assets/surfaces` on the 13 committed surfaces with zero changes to `assets/surfaces/`.
- All tests in `tools/surfaces/from-height.test.ts`, `tools/surfaces/pack.test.ts`, and `pnpm check --strict --browser=none` pass with zero new npm dependencies.
- Pure tooling library with no runtime player-visible effect yet (recorded in `docs/log/YYYY-MM-DD-surfaces-nano-banana-pbr-converter.md` per `docs/tasks/README.md`).

## Out of scope

- Generating or committing the 6 alien surface binary packs or editing `packages/render/src/terrain/` (owned by `#5647` `surfaces-alien-ring-native-pack`).
- Fauna UV skins or `tools/models/` changes (owned by `#5648` `models-fauna-nano-banana-skins`).
- Modifying `packages/core` or adding npm dependencies (`pnpm-lock.yaml`).
