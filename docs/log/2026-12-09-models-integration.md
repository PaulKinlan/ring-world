# 2026-12-09 — #1116: Models integration (`?flags=models`)

- **Agent:** `antigravity gemini-4-neon` (`testkit-fix`)
- **Task:** `docs/tasks/models-integration.md` (Wave 17, M2)
- **Issue:** `#1116`
- **Branch:** `antigravity/feat-1116-models-integration` (PR #1211)

## Summary

Completed end-to-end `?flags=models` web integration wiring deterministic worldgen model sites
(`modelSitesFor` from `@arcward/worldgen`), published `/assets/models/manifest.json` + hashed
`.glb` assets (`assets-models-publish` `#1115`, Vite/collector static serving `#1416`), and
zero-`@arcward/core` MessagePort forwarding to `ModelPass` in `apps/web/src/workers/render.ts`.

## Changes (strictly inside task `owns` + render worker hook composition)

- `apps/web/src/models/packer.ts`:
  - Camera-relative instance packer writing 8-float records (`MODEL_INSTANCE_STRIDE`, `MODEL_INSTANCE_FIELD`) in Arcward's local frame (`x = +s`, `y = +u`, `z = +h`) using `deltaPosS` so Great-Ring coordinates stay exact across wrap seams.
  - Deterministic kind/seed model-index lookup (`indexModelManifest`, `selectModelIndexForSite`), smooth draw-distance fade (`computeModelFade`), zero steady-state allocations, and mounted Flycycle / Personal Ship craft instance appending (`appendCraftModelInstance`) when `?flags=models,craft` are both on.
- `apps/web/src/models/tile-cache.ts`:
  - Bounded LRU `ModelSiteTileCache` querying `MODEL_SITE_TILE_LEVEL` (`2`, 256 m) tiles around `tileKeyAt(camera, level, circumferenceM)` with reused scratch buffers (`#sitesScratch`, `#visited`), clearing cleanly on ring switch, and recording per-tile generation time to `obs.hist('modelSitesMs', elapsedMs)`.
- `apps/web/src/models/render-bridge.ts`:
  - Zero-`@arcward/core` MessagePort bridge (`attachModelsRenderBridge`, `createModelsSender`) forwarding `setManifest(manifest, { baseUrl })` (matching `ModelPass.setManifest`), packed `setInstances` (with transferred slice buffer), and `clear` to `ModelPass` with automatic device-loss replay (`onPasses`) and ring isolation (`onRing`).
- `apps/web/src/models/boot.ts`:
  - Main-thread `attachModels` coordinator loading `/assets/models/manifest.json`, defaulting `queryModelSites` directly to `modelSitesFor` (`@arcward/worldgen`), subscribing to sim `view` + sim `craft` + `subscribeCraftTelemetry` (`apps/web/src/craft/bridge.ts`) + `onRingChange`, deduplicating consecutive empty batches, and tearing down cleanly.
- `apps/web/src/flags/models.ts`:
  - Fully lazy-loaded `?flags=models` feature flag (`export const MODELS_FLAG = 'models'` inline, `import('../models/boot.ts')` only when enabled) — zero bundle, CPU, network, and GPU cost when off.
- `apps/web/src/workers/render.ts`:
  - Composes `attachModelsRenderBridge` into the render worker hook chain.
- `apps/web/src/models/packer.test.ts` & `apps/web/src/flags/models.browser.test.ts`:
  - Node unit tests + real Chromium browser tests proving flag-off inertness, great-ring seam packing, craft model appending (both sim event and `publishCraftTelemetry` bridge), LRU + `modelSitesMs` telemetry, device-loss replay (`setManifest` `{ baseUrl }` + instances), real `modelSitesFor` ruin discovery across 3 rings (`amber-hollow`, `kulnon-berosrus`, `velvet-ridge`), real `/assets/models/manifest.json` HTTP serving via Vite, and `@arcward/perfkit` `measureBudget` per-tile verification.
- `demos/models/README.md`:
  - Standalone demo README with exact ruin-adjacent addresses on three rings (`amber-hollow`, `kulnon-berosrus`, `velvet-ridge`), `render-craft` placeholder handoff note, and recorded perf measurements.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`).
- `@arcward/web` `tsc --noEmit` (browser + node) & `biome check`: PASS (`0` errors / `0` issues).
- `@arcward/web` `vite build`: PASS (`1.06 s`, bundles `/assets/models/` cleanly).
- Node `src/models/packer.test.ts`: **1/1 file, 7/7 tests PASS** (`346 ms`):
  - `modelSitesFor` (level 2): **`0.0034 ms/tile` raw best / `0.0034 ms/tile` normalised** (`runnerFactor=1.00`, ~300× under `1.0 ms/tile` budget).
  - Verified ruin-adjacent demo addresses:
    - `amber-hollow` (`tuned`): `/r/amber-hollow/ba-bil/-519.436,-2.33?t=0.4&look=0,-4&class=tuned&flags=models` (1+ ruin)
    - `kulnon-berosrus` (`small`): `/r/kulnon-berosrus/ba-bil/-127.501,11.763?t=0.42&look=0,-4&class=small&flags=models` (3+ ruins)
    - `velvet-ridge` (`great`): `/r/velvet-ridge/ba-bil/-4980.036,-5.529?t=0.38&look=0,-4&class=great&flags=models` (3+ ruins)
- Chromium isolated `src/flags/models.browser.test.ts`: **1/1 file, 3/3 tests PASS** (`540 ms`, fetches real `/assets/models/manifest.json` and streams `>= 3` real `kulnon-berosrus` ruins over `MessagePort` -> `attachModelsRenderBridge` -> `ModelPass` taker; flag-off transfers zero port).
- `gpu.models` hardware measurement (Apple Metal 3, `packages/render/src/models/pass.browser.test.ts`): `0.084–0.089 ms` p50 (budget `<= 0.8 ms`), 4096 instances prepare median `0.245 ms`, `0` WebGPU validation errors.
