# 2026-12-14 — Wave 46/Audit A04: Deterministic 24-World Reference Gallery (`#5994`)

- **Issue:** `#5994` (`Closes #5994`)
- **Contributor:** `[antigravity gemini-4-hydrogen (light)]`
- **Branch:** `antigravity/feat-5994-deterministic-reference-gallery`

## Scope

Strictly inside `tools/bench/src/gallery/**` and this log (`tools/bench/package.json` and `tools/bench/scenes/ref-*.ts` untouched).

## Design Summary

- **`types.ts`:** Defines schema v1 for `GalleryEntry`, `GalleryCoverageAxis`, `GalleryResolvedFacts`, `GalleryFailureKind` (`pass`, `updated`, `world-drift`, `blank-frame`, `missing-baseline`, `visual-regression`, `unsupported-adapter`, `capture-error`), provenance manifests, and contact-sheet / diff reports.
- **`resolve.ts`:** Deterministically resolves each entry's `canonicalAddress` and `playableUrl` through `@arcward/address`, `@arcward/ringspec`, and `@arcward/worldgen` (`ringKey`, `specFingerprint`, `place`, `terrainHeightM`, `provinceStyle`, `waterDepthM`, nearest cave & hero landmark bearings/distances) and diagnoses `'world-drift'` mismatches before image comparison.
- **`manifest.ts`:** Curates 24 distinct deterministic worlds (`24` unique `ringKey`s across small/closed/banded/deep/topopolis cylinders and tuned/orbital/great rings) covering all 9 contrast categories plus ordinary-arrival and difficult-regression shots, while preserving all 7 existing `ref-*` views cleanly.
- **`validate.ts`, `diff.ts`, `report.ts`, `runner.ts`, `cli.ts`:** Validates manifest invariants and coverage tables, wraps `compareGalleryImages` and `inspectUniformFrame` for distinct failure diagnostics and strict software/hardware adapter separation, renders tag-grouped HTML contact sheets + before/after/diff cards, and exposes opt-in CLI subsets (`pilot`, `quick`, `full`, `--id`, `--tags`).
