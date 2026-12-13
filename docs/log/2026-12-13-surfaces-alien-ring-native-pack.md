# 2026-12-13 · Alien Ring-Native Surface Pack (`surfaces-alien-ring-native-pack`, #5647)

- **Tool / Model:** Antigravity (`gemini-4-neon`)
- **Task:** `docs/tasks/surfaces-alien-ring-native-pack.md` (Wave 39, Slice 2, `Closes #5647`)
- **Design / Decision:** `docs/design/71-offline-nano-banana-pbr-asset-forge.md`, `docs/decisions/2026-12-13-offline-nano-banana-pbr-asset-forge.md`
- **Branch:** `antigravity/feat-5647-surfaces-alien-ring-native-pack`

## What was done

1. **Packed 6 colour-free Nano Banana 3 ring-native alien & Builder surfaces (`assets/surfaces/`):**
   - Authored `tools/surfaces/alien-catalog.ts` (`220` LOC) registering all 6 `kind: 'local-height'` entries (`builder-alloy-plate`, `xenomoss-lattice`, `columnar-basalt`, `monolith-relief`, `chitin-strata`, `alien-bark-plated`) with pinned `sourceSha256`, `promptFile`, `normalStrength`, `repairSeam: true`, and Design 71 §3.1 `RoughnessProfile` parameters.
   - Committed Rule 5 provenance (`assets/surfaces/sources/<id>/{prompt.json,SOURCE.md}`) alongside every surface recording the verbatim Design 71 §3.1 prompt, source SHA-256, deterministic conversion CLI command, and measured seamlessness & normal statistics.
   - Packed all 6 alien surfaces into `assets/surfaces/{1k,2k}/{bc,fallback}/` (BC5 KTX 2.0 with ZLIB supercompression + RGB8 PNG fallbacks) and merged them at indices `13..18` in `assets/surfaces/manifest.json` while keeping the 13 existing terrestrial CC0 scans untouched bit-for-bit (`0..12`). Updated `assets/surfaces/README.md` and `tools/surfaces/pack.test.ts`.
   - Fixed a false-positive baseline bug in `tools/surfaces/from-height.ts` (`computeRolledSpectralCrossRatio`, `597` LOC `<= 600` cap) where legitimately seamless rectilinear/anisotropic plates (`monolith-relief`, `chitin-strata`, `alien-bark-plated`, `xenomoss-lattice`) were flagged because rolled `u=0`/`v=0` axis energy was compared only against off-axis energy without comparing against the unrolled Hann-windowed baseline. Added a periodic rectilinear regression test in `tools/surfaces/from-height.test.ts` verifying periodic grids pass while step-discontinuous ramps still fail.
   - Tuned `xenomoss-lattice` `normalStrength` from `3.8` to `2.2` so its ultra-dense voronoi cellular pores pack cleanly inside the strict `<= 850 KB` 1K (`806 KB`) and `<= 3.20 MB` 2K (`2.82 MB`) per-surface budgets while exceeding `30 dB` 2K normal PSNR (`30.38 dB`).

2. **Expanded terrain surface shader & materials library (`13 -> 19` layers, `SURFACE_META_SLOTS 16 -> 32`):**
   - `packages/render/src/terrain/materials/manifest.ts`: appended `ALIEN_SURFACE_IDS` (`13..18`), `FOUNDATION_SURFACE_ID = 'builder-alloy-plate'`, raised `SURFACE_META_SLOTS = 32`, and added exact packed `SURFACE_DEFAULTS`.
   - `packages/render/src/terrain/materials/provinces.ts`: raised `SURFACE_UNIFORMS_BYTES` from `464` (`29 * 16`) to `720` (`45 * 16`), exported `SURFACE_CANOPY_A_WORD = 172` and `SURFACE_CANOPY_B_WORD = 176`, wired alien surfaces into ring provinces (`redwold` -> `xenomoss-lattice` / `alien-bark-plated`, `needle-sea` & `ember-breach` -> `columnar-basalt`, `stillwater-pans` -> `monolith-relief`, `banded-reach` & `amber-erg` -> `chitin-strata`, `machine-coast` -> `builder-alloy-plate` / `monolith-relief`), and added `{ alienSurfaces?: boolean }` programmatic fallback support for terrestrial A/B comparison without introducing an unregistered URL flag.
   - `packages/render/src/terrain/materials/streaming.ts` (`112` LOC) & `library.ts` (`808` LOC, zero growth past god-file cap): added active-province-scoped lazy streaming (`streamScope: 'province'` default, `'all'` optional) so initial download fetches only the active province's unique layers plus the foundation layer (`<= 4.50 MB` 1K / `<= 16.00 MB` 2K) and `setProvince()` lazily streams newly needed unresident layers on province transition.
   - `packages/render/src/terrain/terrain-material.wgsl`: resized `layerStats` to `array<vec4<f32>, 32>`, updated all layer clamps (`15u -> 31u`, `15.0 -> 31.0`), fixed `sandOverride` (`L1114`: `surfaceMat.layerIds.x != 9u -> != 11u` so `stillwater-pans` `salt-crust` skips sand override as intended; added regression assertion in `materials.test.ts`; filed `#5728` for `surface-helpers.wgsl:88`), and routed foundation exposures (`materialId == 5u && surfaceMat.layerStats[13].w > 0.5`) to layer `13u` (`builder-alloy-plate`) with zero extra `textureSampleGrad` calls (`<= 8` maintained).

3. **Downstream compatibility fixes (`@coordinator`-approved in `#13898`):**
   - `packages/render/src/models/material/province.ts:33`: match `'xenomoss-lattice'` alongside `'moss'` in `coverFor` so `redwold` models keep upward moss accumulation under default alien surfaces.
   - `tools/models/src/meshopt.test.ts`: read expected fallback PNG count (`manifest.surfaces.length * 2` = `38`) from `assets/surfaces/manifest.json` instead of the hardcoded `26` (13-surface) count.

## Measured Asset Budgets, Seamlessness & PSNR

### Per-surface offline Nano Banana 3 plates (2048px, `repairSeam: true`)

| Surface ID | Layer | `normalStrength` | `seamRatioH / V` (`<= 1.35`) | `crossEnergyRatio` (`<= 1.50`) | `meanNx / meanNy` (`\|m\| <= 0.03`) | `meanH / meanR` | 1K BC5 (`<= 850 KB`) | 2K BC5 (`<= 3.20 MB`) | 1K FB (`<= 850 KB`) | 2K FB (`<= 3.20 MB`) | 2K Normal PSNR (`>= 28 dB`) | 2K HR PSNR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `builder-alloy-plate` | 13 | `3.2` | `0.2824 / 0.2211` | `1.2353` | `-0.0001 / -0.0013` | `0.6260 / 0.3497` | `457,132 B` (`446 KB`) | `1,579,533 B` (`1.54 MB`) | `561,653 B` | `2,078,973 B` | `34.62 dB` | `34.50 dB` |
| `xenomoss-lattice` | 14 | `2.2` | `0.6595 / 0.6350` | `0.8910` | `0.0000 / 0.0005` | `0.4225 / 0.7833` | `806,088 B` (`787 KB`) | `2,823,740 B` (`2.76 MB`) | `712,485 B` | `2,785,553 B` | `30.38 dB` | `31.21 dB` |
| `columnar-basalt` | 15 | `4.4` | `0.5635 / 0.5282` | `1.3497` | `0.0002 / -0.0001` | `0.6104 / 0.6656` | `682,911 B` (`667 KB`) | `2,294,498 B` (`2.24 MB`) | `688,574 B` | `2,591,844 B` | `31.99 dB` | `32.37 dB` |
| `monolith-relief` | 16 | `3.6` | `0.5164 / 0.3617` | `0.8707` | `0.0000 / -0.0016` | `0.5929 / 0.5498` | `783,130 B` (`765 KB`) | `2,615,662 B` (`2.55 MB`) | `719,156 B` | `2,711,429 B` | `30.63 dB` | `31.84 dB` |
| `chitin-strata` | 17 | `4.0` | `0.6547 / 0.6072` | `1.1532` | `0.0001 / 0.0035` | `0.6234 / 0.4214` | `520,722 B` (`509 KB`) | `1,768,120 B` (`1.73 MB`) | `606,175 B` | `2,230,284 B` | `35.10 dB` | `33.64 dB` |
| `alien-bark-plated` | 18 | `4.2` | `0.5770 / 0.5906` | `0.9873` | `0.0004 / 0.0012` | `0.5297 / 0.8097` | `773,114 B` (`755 KB`) | `2,565,819 B` (`2.51 MB`) | `709,357 B` | `2,688,632 B` | `30.98 dB` | `32.21 dB` |

### Whole-library totals (19 surfaces, `pack.ts --verify`)

| Tier & Format | Measured Total | Budget | Headroom |
| --- | --- | --- | --- |
| 1K BC5 KTX2 (19 surfaces) | `13,650,815 B` (`13.65 MB`) | `< 16.00 MB` | `14.7%` under budget |
| 2K BC5 KTX2 (19 surfaces) | `51,420,105 B` (`51.42 MB`) | `< 56.00 MB` | `8.2%` under budget |
| 1K Fallback PNG (19 surfaces) | `12,036,267 B` (`12.04 MB`) | `< 16.00 MB` | `24.8%` under budget |
| 2K Fallback PNG (19 surfaces) | `47,145,857 B` (`47.15 MB`) | `< 56.00 MB` | `15.8%` under budget |

### Active-province initial download transfer (`streamScope: 'province'`, including `builder-alloy-plate`)

| Province | Unique Layers | 1K BC5 (`<= 4.50 MB`) | 2K BC5 (`<= 16.00 MB`) | 1K FB (`<= 4.50 MB`) | 2K FB (`<= 16.00 MB`) |
| --- | --- | --- | --- | --- | --- |
| `bloom-downs` (default landing) | 6 | `3.39 MB` (`-65%` vs eager 13) | `14.36 MB` (`-62%` vs eager 13) | `3.25 MB` | `13.05 MB` |
| `redwold` | 6 | `3.26 MB` | `11.44 MB` | `3.36 MB` | `12.86 MB` |
| `needle-sea` | 6 | `3.78 MB` | `13.31 MB` | `3.59 MB` | `13.69 MB` |
| `stillwater-pans` | 5 | `3.29 MB` | `12.31 MB` | `3.06 MB` | `11.85 MB` |
| `blue-shelf` | 5 | `2.66 MB` | `10.00 MB` | `2.63 MB` | `10.36 MB` |
| `banded-reach` | 6 | `4.39 MB` | `15.81 MB` | `3.88 MB` | `14.81 MB` |

## Verification

- **Part-1 (zero-Chromium verification):**
  - `node tools/surfaces/pack.ts --verify --out assets/surfaces`
  - `pnpm --dir tools/surfaces test` (26/26 pass)
  - `pnpm --filter @arcward/render typecheck && lint && test:node && build`
  - `pnpm --filter @arcward/web typecheck && test:node`
  - `node tools/check/src/cli.ts`
- **Pending (Part-2 / real GPU):**
  - `TURBO_FORCE=true pnpm check --strict` (WebGPU browser suite) once the serialized Chromium slot is granted.
  - Real-GPU benchmark (`pnpm bench --gpu-check`) and visual screenshots on Apple Metal 3 (PR will carry `needs-gpu-check` until committed or checked).
