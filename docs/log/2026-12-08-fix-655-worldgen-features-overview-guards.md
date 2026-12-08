# 2026-12-08 — Fix #655 (`packages/worldgen` features & overview guards)

**Tool / model:** Antigravity (Gemini 4 Neon)  
**Issue:** #655 (`found`, `bug`, `size-S`)  
**Branch:** `antigravity/fix-655-worldgen-features-overview-guards`

## Summary

Proactive audit of `packages/worldgen/src/features/**` and `packages/worldgen/src/overview/**` (excluding `overview/plants/**`) identified 6 concrete bugs across overview inland-water stamping/validation and notable-feature boundary/input handling. All 6 were fixed with zero changes to valid-input behavior or golden overview fingerprints:

1. **`packages/worldgen/src/overview/inland-water.ts` — `applyInlandWater` ringKey & bounds guards:**
   - Rejects mismatched `band.ringKey !== w.ringKey` so stale bands from another ring of identical dimensions cannot be stamped or poison `w.stamped`.
   - Guards invalid `band.rows`, undersized `band.albedo`/`band.heights` buffers, and non-finite `dirtyRows`.
2. **`packages/worldgen/src/overview/inland-water.ts` — `makeOverviewInlandWater` dimension checks:**
   - Validates `width` and `height` as positive safe integers with `Number.isSafeInteger(width * height)`, matching `generateOverview`.
3. **`packages/worldgen/src/overview/inland-water.ts` — province ordering & indexing checks:**
   - Validates finite `sM` in `overviewStartColumn` and `overviewProvinceOrder`, and safe-integer `startCol` / in-range `index` in `overviewProvinceAt`.
4. **`packages/worldgen/src/overview/inland-water.ts` — network geometry, river width, level, and `+half` row clamping:**
   - Validates finite `originS`/`originU` and positive finite `cellM` before mutating `w.added` in both `addNetworkToOverview` and `addPackedNetworkToOverview`.
   - Ignores non-finite or non-positive river `widthM` (preventing negative subtraction or `NaN` poisoning of `coverM2`), ignores non-finite `level`, and clamps `ya` to `[0, w.height - 1]` with `if (yb < ya) continue`.
5. **`packages/worldgen/src/features/walking.ts` — `featuresNear` input validation, `-0` cache guard, and exact sector `u` bounds:**
   - Validates finite `pos.{ts0, s, u, h}` (throwing `RangeError`).
   - Computes inclusive sector `j` bounds with `Math.ceil(uLo / S - 0.5)` / `Math.floor(uHi / S + 0.5)` and normalizes `-0` to `0`, covering both `j = -1` and `j = 0` at `u = -0.5 * S` and preventing `-0` from poisoning `sectorFeatures` cache entries.
6. **`packages/worldgen/src/features/{sector,probe}.ts` — `-0` normalisation and narrow-sector clamp safety:**
   - Normalizes `-0` in `sectorBoundsFor` and `sectorFeatures`.
   - Adapts edge margins on narrow sectors (`lenS < 8` or `lenU < 8`) and guards `sMax < sMin || uMax < uMin` / small spans in `snapToStandableNear` so candidates never clamp outside sector bounds.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/worldgen typecheck`: PASS
- `pnpm --filter @arcward/worldgen lint`: PASS (`131` files, `0` issues)
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/overview/ src/features/`: **5/5** active suites (**33/33** tests PASS; `golden.test.ts` bit-for-bit unchanged; `inland-water.test.ts` 8/8; `features.test.ts` 11/11; `overview.test.ts` 6/6; `plants.test.ts` 7/7)
- `pnpm --filter @arcward/worldgen exec vitest run --project chromium-isolated src/features/worker.browser.test.ts src/overview/worker.browser.test.ts src/overview/golden.browser.test.ts`: **3/3** files, **5/5** tests PASS (`4.63 s`)
- `pnpm --filter @arcward/sim exec vitest run --project node src/atlas/atlas.test.ts`: **1/1** file, **11/11** tests PASS (`427 ms`)

