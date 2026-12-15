# 2026-12-15 — perf(assets,render): drop redundant 2K fallback surface PNGs (#6476)

- **Author:** `[antigravity wave40-builder]`
- **Issue:** `#6476` (Refs `#5374`, `#5609`, `#5647`, `#5450`)
- **Branch:** `antigravity/perf-6476-drop-2k-surface-fallbacks`

## Root Cause

`assets/surfaces/2k/fallback/*.png` stored `38` redundant `2K`-tier fallback PNGs (`47,145,857 B` / `44.96 MiB`) even though every surface already ships `2k/bc/*.ktx2` (`51,420,105 B` / `49.04 MiB`) for desktop WebGPU adapters supporting `texture-compression-bc` and `1k/fallback/*.png` (`12,036,267 B` / `11.48 MiB`, `512×512`) for non-BC fallback adapters (`auditSurfaceFallbackAssets`, `tools/models/src/meshopt.ts`). Copying `2k/fallback/` into `apps/web/dist/assets/surfaces/` inflated deployed assets by `47.15 MB`.

## Changes

- **`assets/surfaces/2k/fallback/**`, `assets/surfaces/manifest.json`, `assets/surfaces/README.md`:**
  - Deleted all `38` `assets/surfaces/2k/fallback/*.png` files (`-47,145,857 B` / `-44.96 MiB`).
  - Removed `tiers['2k'].fallback` entries from `assets/surfaces/manifest.json` (`totals.fallback2kBytes = 0`, `totals.bc1kBytes = 13,650,815`, `totals.bc2kBytes = 51,420,105`, `totals.fallback1kBytes = 12,036,267`).
- **`packages/render/src/terrain/materials/{manifest,library,streaming}.ts` & `materials.test.ts`:**
  - Made `SurfaceTierEntry.fallback` optional on `'2k'` (still required on `'1k'`) so backward-compatible mock manifests still parse while committed `assets/surfaces/manifest.json` parses cleanly.
  - Capped `surfaceTierForQuality(quality, format)` to `'1k'` whenever `format === 'fallback'` (`bc` still scales `1k <-> 2k` across quality tiers) and guarded `allocateTierArrays`, `loadSurfacePair`, and `computeSurfaceTransferBytes`.
  - Updated `materials.test.ts` (`libRetire` using real committed `1k/bc/rock-layered.*.ktx2` bytes for `1k <-> 2k` GPU retirement + added `libFbCap` verifying `high` + `'fallback'` stays capped at `'1k'` and never requests `/2k/fallback/`).
- **`apps/web/dev/surfaces.ts` & `surfaces.test.ts`:**
  - Restricted `resolveSurfaceAsset` and `copySurfaceAssets` to exclude `2k/fallback/`.
- **`tools/surfaces/pack.ts` (`1,224 <= 1,231` LOC) & `pack.test.ts`:**
  - Omitted `2k/fallback/*.png` output in `packLibrary`, made `tiers['2k'].fallback` optional in `verifyPackedLibrary`, and verified zero stale `2k/fallback` files remain.
- **`tools/models/src/meshopt.test.ts`:**
  - Pinned committed `assets/surfaces` audit to `fallback2kFiles === 0`, `fallback2kBytes === 0`, `potentialSavingsBytes === 0`, alongside a synthetic tmpdir test for `auditSurfaceFallbackAssets`.

## Measurements (`apps/web/dist`)

- Total `apps/web/dist`: **`267.95 MiB` (`280.97 MB`) -> `222.98 MiB` (`233.81 MB`)** (`-44.97 MiB` / `-47.16 MB`).
- Deployed assets excluding `.js.map`: **`190.83 MiB` (`200.10 MB`) -> `145.85 MiB` (`152.94 MB`)** (`.png`: `56.46 MiB -> 11.50 MiB`).

## Checks

- Stage-1 off-GPU check (`--strict --browser=none`; zero Chromium launched here): verified cleanly on final HEAD.
- Pending Stage-2 `[chromium-slot]` browser suite (`@arcward/render`, `@arcward/web`, `@arcward/tool-bench test:browser`).
