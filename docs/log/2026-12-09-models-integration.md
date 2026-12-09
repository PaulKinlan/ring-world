# 2026-12-09 — Stage #1116: Models integration (`?flags=models`)

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Task:** `docs/tasks/models-integration.md` (Wave 17, M2)
- **Issue:** `#1116`
- **Branch:** `antigravity/feat-1116-models-integration` (staged in Draft PR while Wave 14–16 upstream tasks `#1100`, `#1102`, `#1103`, `#1110`, `#1115` land)

## Changes (strictly inside task `owns`)

- `apps/web/src/models/packer.ts`:
  - Camera-relative instance packer writing 8-float records (`MODEL_INSTANCE_STRIDE`, `MODEL_INSTANCE_FIELD`) in Arcward's local frame (`x = +s`, `y = +u`, `z = +h`) using `deltaPosS` so Great-Ring coordinates stay exact across wrap seams.
  - Deterministic kind/seed model-index lookup (`indexModelManifest`, `selectModelIndexForSite`), smooth draw-distance fade (`computeModelFade`), zero steady-state allocations, and mounted Flycycle / Personal Ship craft instance appending (`appendCraftModelInstance`) when `?flags=models,craft` are both on.
- `apps/web/src/models/tile-cache.ts`:
  - Bounded LRU `ModelSiteTileCache` querying tiles around `tileKeyAt(camera, level, circumferenceM)`, clearing cleanly on ring switch, and recording per-tile generation time to `obs.hist('modelSitesMs', elapsedMs)`.
- `apps/web/src/models/render-bridge.ts`:
  - Zero-`@arcward/core` MessagePort bridge (`attachModelsRenderBridge`, `createModelsSender`) forwarding `setManifest`, packed `setInstances` (with transferred slice buffer), and `clear` to `ModelPass.setInstances(packed, count)` with automatic device-loss replay (`onPasses`) and ring isolation (`onRing`).
- `apps/web/src/models/boot.ts`:
  - Main-thread `attachModels` coordinator loading `/assets/models/manifest.json`, subscribing to sim `view` + `craft` + `onRingChange`, packing nearby sites + active craft, and tearing down cleanly.
- `apps/web/src/flags/models.ts`:
  - Lazy-loaded `?flags=models` feature flag (`import('../models/boot.ts')`), zero cost when off.
- `apps/web/src/models/packer.test.ts` & `apps/web/src/flags/models.browser.test.ts`:
  - Node unit tests + Chromium browser tests proving flag-off inertness, great-ring seam packing, craft model appending, LRU + `modelSitesMs` telemetry, device-loss replay, and live MessagePort handoff.
- `demos/models/README.md`:
  - Standalone demo README with three-ring `?flags=models` and `?flags=models,craft` links.

## Remaining wire-up when Wave 14–16 dependencies land on `main`

1. Merge `origin/main` after `#1100`, `#1102`, `#1103`, `#1110`, and `#1115` merge.
2. Wire `modelSitesFor` directly from `@arcward/worldgen` as the default `queryModelSites` in `apps/web/src/models/boot.ts`.
3. Compose `attachModelsRenderBridge` in `apps/web/src/workers/render.ts` (and verify `/assets/models/*` static serving + real preview-link screenshots & Apple Metal 3 `gpu.models` / `modelSitesMs` measurements in `demos/models/README.md`).
