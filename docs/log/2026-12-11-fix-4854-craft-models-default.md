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

## Real Apple Metal 3 GPU Verification & Per-Frame Cost

Measured on `apple metal-3` (1920x1080, dpr 1, stationary airborne viewpoint) via 6 interleaved 5 s `obs` windows (`suit -> flycycle -> ship -> ship -> flycycle -> suit`) running live game pages with `0` console errors, `0` page errors, and `0` `obs` errors:

### 1. Visual & Network Behavior

- **Desktop High (`/r/amber-hollow/ba-bil?t=0.42&telemetry=off`, `Models flag active: true`):** Both **Lancer** (`craft/flycycle`) and **Swept Delta Cruiser** (`craft/personal-ship`) render in full 3D with terrain shadows and suppress procedural 2D `CraftPass` lines once GLBs upload.
- **Low Quality (`/r/amber-hollow/ba-bil?q=low&t=0.42&telemetry=off` and bare `/?q=low&t=0.42&telemetry=off`, `Models flag active: false`):**
  - Unmounted cold boot / Suit walking triggers **0** `/assets/models/` fetches (`manifest.json` = 0, `.glb` = 0).
  - Launching **Flycycle** and **Personal Ship** fetches only `/assets/models/manifest.json`, `craft/flycycle/flycycle.1e1e3804.glb`, and `craft/personal-ship/personal-ship.2e637171.glb` (**0** ruins, stations, or props downloaded) and renders both 3D GLB silhouettes cleanly in-world with cast shadows.

### 2. Per-Frame GPU Cost (`ms` on `apple metal-3`, 1920x1080 dpr 1)

`ModelPass` (`order = 230`) renders inside `Renderer`'s coalesced opaque `sharedColorPass` (`PASS_ORDER.terrain` 200 .. `PASS_ORDER.sceneCopy` 270), so its raster cost appears in `gpu.prepass` (prepass), `gpu.shadows` (shadow map), and `gpu.terrain` + `gpu.frame` (total GPU frame time), while `gpu.models` reports `0.0000 ms` inside the shared pass:

- **Low Quality (`?q=low`):**
  - `Suit` baseline (`0` craft instances, `n=224,188`): `gpu.frame` median `2.5146 ms` (p95 `2.9911 ms`), `gpu.prepass` `0.3691 ms`, `gpu.shadows` `0.0787 ms`, `gpu.terrain` `1.1466 ms`, `render.frame` CPU `2.0021 ms`.
  - `Flycycle` (Lancer, `n=211,196`): `gpu.frame` median `2.6623 ms` (p95 `3.4881 ms`, **`+0.1477 ms` GPU/frame** vs Suit), `gpu.prepass` `0.4318 ms` (`+0.0627 ms`), `gpu.shadows` `0.0865 ms` (`+0.0078 ms`), `gpu.terrain` `1.2714 ms` (`+0.1248 ms`), `render.frame` CPU `2.0858 ms` (`+0.0837 ms`).
  - `Personal Ship` (Swept Delta Cruiser, `n=207,205`): `gpu.frame` median `2.7862 ms` (p95 `3.3395 ms`, **`+0.2716 ms` GPU/frame** vs Suit), `gpu.prepass` `0.4325 ms` (`+0.0634 ms`), `gpu.shadows` `0.0817 ms` (`+0.0030 ms`), `gpu.terrain` `1.3732 ms` (`+0.2266 ms`), `render.frame` CPU `2.0603 ms` (`+0.0582 ms`).
- **Desktop High (default `models` ON):**
  - `Suit` baseline (`n=129,140`): `gpu.frame` median `5.8557 ms` (p95 `7.1779 ms`), `gpu.prepass` `0.7906 ms`, `gpu.shadows` `0.1596 ms`, `gpu.terrain` `1.8280 ms`, `render.frame` CPU `3.2702 ms`.
  - `Flycycle` (Lancer, `n=130,107`): `gpu.frame` median `6.2092 ms` (p95 `7.5420 ms`, **`+0.3535 ms` GPU/frame** vs Suit), `gpu.prepass` `0.9084 ms` (`+0.1178 ms`), `gpu.shadows` `0.1974 ms` (`+0.0378 ms`), `gpu.terrain` `1.9851 ms` (`+0.1571 ms`), `render.frame` CPU `3.3803 ms` (`+0.1101 ms`).
  - `Personal Ship` (Swept Delta Cruiser, `n=99,115`): `gpu.frame` median `6.4382 ms` (p95 `7.6646 ms`, **`+0.5825 ms` GPU/frame** vs Suit), `gpu.prepass` `0.9468 ms` (`+0.1562 ms`), `gpu.shadows` `0.1509 ms` (`-0.0087 ms`), `gpu.terrain` `2.1422 ms` (`+0.3142 ms`), `render.frame` CPU `3.5493 ms` (`+0.2791 ms`).

## Off-GPU & Final Check Status

- Initial off-GPU full `--browser=none` check passed on `d8b6f6c7c` (`19/19` repo checks + `320/320` test files / `1,869/1,869` tests PASS in `101 s`).
- Full uncached `[chromium-slot]` `pnpm check --strict` after merging latest green `origin/main` (`714631d45`) on `66faeda43` -> **`pnpm check passed on 66faeda43 in 60 s`** (`0` cached across all tasks; `19/19` repo checks `2.5 s`; `@arcward/web:lint` `1,230` files; `typecheck`; `build` `2,603` modules; `@arcward/web:test:node` **`329/329` / `1,948/1,948`** `10.72 s`; `@arcward/web:test:browser` **`113/113` / `364/364`** in `28.18 s` + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`** in `14.02 s`).
