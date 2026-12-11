# 2026-12-11 — Craft 3D Models on Default Desktop High & Low Quality (`#4854`)

- **Tool / Model:** Antigravity (`gemini-flash-next`, swarm role `player-controller`)
- **Issue:** `PaulKinlan/ring-world#4854`
- **Branch:** `antigravity/fix-4854-craft-models-default`

## Root Cause Audit

Audited how Craft 3D GLBs (`craft/flycycle` Lancer per decision `2026-12-09-flycycle-silhouette-lancer` and `craft/personal-ship` Swept Delta Cruiser per decision `2026-12-09-personal-ship-swept-delta-cruiser`) are wired on default entry paths:

1. **Desktop High (`bare /`, `!lowStart`):** `WORLD_OBJECTS_DEFAULT_FLAGS` includes `'models'`, `flags/models.ts` lazily loads `models/boot.ts`, `assets/models/manifest.json` ships `craft/flycycle` (`flycycle.1e1e3804.glb`, 8,483 vertices, 317,116 B, LOD0 41,676 indices) and `craft/personal-ship` (`personal-ship.2e637171.glb`, 3,184 vertices, 116,804 B, LOD0 8,556 indices), and `models/packer.ts` + `models/render-bridge.ts` stream the mounted craft instance while suppressing `CraftPass`'s 2D procedural framing (`setExternalModelTier(..., true)`).
2. **Low Quality (`?q=low`, `?quality=low`, coarse-pointer mobile phones, remembered lighter-graphics offer):** `resolveSkeletonDefaultFlags(..., { lowStart: true })` strips `WORLD_OBJECTS_SET` (including `'models'`). As a result, `ModelPass` was disabled in the render worker, `flags/models.ts` did not open `__arcwardModelsPort`, and launching Flycycle or Personal Ship fell back to 2D procedural framing lines in `CraftPass`.

## Changes Made

- **Added [`apps/web/src/craft/craft-models.ts`](../../apps/web/src/craft/craft-models.ts):**
  - `filterCraftManifest(manifest)` strips ruins, stations, and props, keeping strictly `kind === 'craft'` entries (`0` worldgen sites imported).
  - `attachCraftModels(app, opts)` dynamically attaches on `__arcwardModelsPort`, defers `/assets/models/manifest.json` fetch and external-tier replacement until a `flycycle` or `ship` mount actually occurs (`0 B` cold-boot JS growth and zero manifest/GLB network requests while walking on Low quality), streams `1` packed instance while mounted, and reverts to `0` instances on dismount (`ModelPass` early-returns with 0 draws).
- **Updated [`apps/web/src/skeleton/bare-launchers.ts`](../../apps/web/src/skeleton/bare-launchers.ts) and [`apps/web/src/skeleton/wire.ts`](../../apps/web/src/skeleton/wire.ts):**
  - Extracted `resolveSkeletonWorkerFlags` in `wire.ts` so `'models'` is included in render `workerFlags` when `craft` is active (via lazy bare-root launcher or `flags/craft.ts`) unless explicitly disabled by `?flags=no-models` or `-models`.
  - Ruins, stations, and world props stay off on Low quality (`models` `FeatureFlag` remains gated by `WORLD_OBJECTS_DEFAULT_FLAGS`).
  - Both `wire.ts` (when `craft` is active without `models` flag) and `defaultLoadCraft` in `bare-launchers.ts` lazily open `__arcwardModelsPort` and dynamic-import `../craft/craft-models.ts`.
- **Added / Updated Unit Tests:**
  - [`apps/web/src/craft/craft-models.test.ts`](../../apps/web/src/craft/craft-models.test.ts): validates real `assets/models/manifest.json` Lancer & Swept Delta metadata, deferred manifest fetch until mount, `MessageChannel` -> `attachModelsRenderBridge` -> `ModelPass`/`CraftPass` streaming, tier switching, dismount to 0 instances, and teardown.
  - [`apps/web/src/skeleton/bare-launchers.test.ts`](../../apps/web/src/skeleton/bare-launchers.test.ts): asserts `../craft/craft-models.ts` is not eagerly imported at cold boot (`FORBIDDEN_EAGER_IMPORTS`) and transfers `__arcwardModelsPort` lazily on `launch('craft')`.
  - [`apps/web/src/skeleton/wire.test.ts`](../../apps/web/src/skeleton/wire.test.ts): asserts High default (`models` flag + pass), Low quality craft-only `models` pass without `models` flag (keeping ruins/stations off), `?flags=no-models`, and `?flags=no-craft` behavior.

## Off-GPU Verification & Real-GPU Measurement Status

- Off-GPU unit & build verification: see latest run recorded on Draft PR / check comments before Ready.
- Real Apple Metal 3 GPU verification & per-frame `ms` cost (Desktop High `/` & Low Quality `?q=low` launching Flycycle Lancer and Personal Ship Swept Delta Cruiser): **pending `[gpu-lock]` check on this PR**.
