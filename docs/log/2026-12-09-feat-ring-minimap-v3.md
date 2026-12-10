# 2026-12-09 — Ring Mini-Map v3 (`?flags=ring-minimap`): Live Generator & Option B Strip Readout, Scale Zoom, Copy Position Link & HUD Yield

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-ring-minimap-v3`

## Summary

Strictly inside `apps/web/src/ring-minimap/**` (zero edits to `apps/web/src/flags/ring-minimap.ts`, `packages/core`, `packages/ui`, `ring-atlas/`, `habitat-telemetry/`, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills):

1. **Live World-Generator & O'Neill Option B Strip Readout (`diagram.ts`, `boot.ts`):**
   - Added `resolveGeneratorDisplayName()` backed dynamically by `@arcward/worldgen`'s `listWorldGenerators()` (all 18+ live generators + clean title-case fallback).
   - Added `habitatClass` (`Open Ring` / `O'Neill Option A` / `O'Neill Option B`), `stripKind`, `stripStatusLabel` (`Land Strip` vs `Window Strip` normalizing even `6` & odd `3` bands -> `3+3`), and `computeNearestStripSeamDistanceM()` (`Seam <dist>` readout alongside rim/end-cap distance).
2. **Interactive Scale Zoom (`Local | Regional | Full Ring`) + 1-Click Copy Position Link (`diagram.ts`, `boot.ts`):**
   - Added `MINIMAP_ZOOM_SCALES`, `computeMinimapViewBox()`, `ctrl.zoom` / `ctrl.setZoom()`, and segmented `role="group"` zoom buttons (`Local`, `Regional`, `Full Ring`) dynamically zooming the SVG `viewBox` around the live player position while keeping canonical `0..160` element coordinates intact.
   - Added `buildMinimapShareUrl()` and high-contrast WCAG AAA **Copy Position Link** button (`#f8fafc` on `#075985`, `aria-live="polite"`, `opts.copyText` -> Clipboard -> `execCommand` fallback with `finally` cleanup, tracked reset `setTimeout` cleared via `clearTimeout` in `stop()`).
3. **Verified Zero HUD Overlap & Hygiene (`boot.ts`):**
   - Added `#5106`-clean `:where(body:has(...))` yield guards (zero `!important`, zero `.aw-ui[hidden]`): shifts `.aw-rm-root` from `top: 112px` to `top: 156px` when both `.aw-oneill-pill:not([hidden])` and `.aw-first-light:not([hidden])` are visible (`#3088`), and scales `.aw-rm-card` `max-height` cleanly above progressive `#3053` 1-/2-line audio captions & `.aw-toast.aw-show`, plus `@media (forced-colors: active)` and `prefers-reduced-motion`.

## Verification

- `node tools/check/src/cli.ts`: **16/16 PASS**
- `biome check apps/web/src/ring-minimap/`: **4 files, 0 issues**
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `vitest run --root apps/web --project node src/ring-minimap/ring-minimap.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts src/skeleton/bundle-diet.test.ts`: **4/4 files, PASS**
- `vite build apps/web`: **PASS**
