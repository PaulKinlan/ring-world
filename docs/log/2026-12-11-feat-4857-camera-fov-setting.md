# 2026-12-11 — Camera Field of View (`50°–110°`) Comfort & Accessibility Setting (`Refs #4857`)

- **Tool / Agent:** Antigravity (`render-taa`)
- **Branch:** `antigravity/feat-4857-camera-fov-setting` (base: `origin/main` `5279bc7f5`)
- **Design reference:** `docs/design/21-player-movement-and-camera.md` (default `80°` horizontal) & `docs/design/30-accessibility.md` (Field of View comfort setting)

## What was built

Wired an end-to-end persisted **Field of View** comfort & accessibility slider (`50°–110°` horizontal at 16:9, default `80°` matching `DEFAULT_FOV_RAD` bit-for-bit) from the Options Drawer -> `App` -> `sim` worker -> `ViewSnapshot.fovRad` -> WebGPU camera & world-space HUD overlays, without touching `packages/core/`, `apps/web/src/save-registry/stores.ts`, or `packages/ui/src/panels/options/panel.ts`:

1. **`packages/sim` — Resting Base FOV + Dynamic Speed FOV Composition:**
   - `packages/sim/src/core/world.ts` & `public.ts`: exported `DEFAULT_FOV_DEG = 80`, `MIN_FOV_DEG = 50`, `MAX_FOV_DEG = 110`, `MIN_FOV_RAD`, `MAX_FOV_RAD`, `MAX_DYNAMIC_FOV_RAD`, `clampFovDeg`, `horizontalFovDegToVerticalRad`, `verticalFovRadToHorizontalDeg`, `clampBaseFovRad`, `getBaseFovRad`, `setFovRad`, and `setFovDeg` (per-world resting base stored in a `WeakMap<World, number>`, keeping `World`/`View` object shapes unchanged).
   - `packages/sim/src/player/traversal-feel.ts`, `player/system.ts`, `fly/system.ts`, `craft/state.ts`, `craft/system.ts`: updated `stepDynamicFov(..., baseFovRad)` and FOV resets across walk, sprint, fly, suit dash, craft boost, teleport, dismount, and ring swap to track `getBaseFovRad(world)` instead of hardcoding `DEFAULT_FOV_RAD`.
   - `packages/sim/src/worker.ts`: added private sideband `CameraFovSimMessage` (`{ __arcwardCameraFov: true, fovDeg?, fovRad? }`) with strict `Object.hasOwn` guard (`isCameraFovSimMessage`), filtered cleanly before `Channel` (zero transport errors), buffered pre-`init`, and applied live with immediate `writeViewSnapshot(run)` so the render worker and every world-space HUD projection update on the very next frame.
2. **`apps/web/src/app.ts` — Live `app.setFov(fovDeg)` & Boot Hydration:**
   - Added optional `readonly fovDeg?: number` and `setFov?(fovDeg: number): void` on `App` with zero new static imports.
   - Reads saved `fovDeg` safely from `arcward.options.v1` on startup (clamping to `[50, 110]`, defaulting to `80°` with no extra worker message when default) and forwards clamped live updates via `simWorker.postMessage({ __arcwardCameraFov: true, fovDeg })`.
3. **`apps/web/src/options-drawer/preferences.ts` & `boot.ts` — Comfort & Accessibility UI:**
   - Added `fovDeg` (`50..110`, default `80`) to `OptionsPreferences` / `DRAWER_PREFERENCE_KEYS` in shared `arcward.options.v1` while preserving all foreign keys (`quality`, `uiScale`, `showPerfHud`, etc.).
   - Mounted **Field of View** range slider (`50°–110°`, step `1°`, live degree readout) and one-click **Reset** button (disabled at `80°`, proper `<label for>` + sibling `<button>`, WCAG 2.2 AA & `@media (forced-colors: active)` clean) inside `Comfort & Accessibility`, updating `app.setFov()`, dispatching `arcward:camera-fov`, and restoring `80°` on `resetDefaults()`.

## Verification & Measurements

- **Cold-boot impact (`#4765`):** `vite build` (`1.77 s`) confirmed `hasOptionsDrawerInHtml: false` (zero new static imports in `app.ts` or `flags/options-drawer.ts`; zero `@arcward/sim` or `options-drawer/` pulled into bare `/` HTML).
- **Targeted 5× repeat Node tests:**
  - `@arcward/sim`: `sim.test.ts`, `worker.test.ts`, `traversal-feel.test.ts`, `fly.test.ts`, `craft/system.test.ts` — **`5/5` files × 5 repeats PASS**.
  - `@arcward/web`: `options-drawer.test.ts`, `app.test.ts`, `bundle-diet.test.ts` — **`3/3` files / `27/27` tests × 5 repeats PASS (`2.72 s`)**.
- **Off-GPU workspace check (`pnpm check --browser=none --no-shared-browser`):** **`pnpm check passed on 5279bc7f5 in 35 s`**:
  - `19/19` repo checks (`2.5 s`)
  - `@arcward/sim`: `lint` `377` files (`287 ms`), `typecheck`, `test:node` **`88 passed | 1 skipped (89)` files / `687 passed | 1 skipped (688)` tests (`14.71 s`)** (pre-existing `water/capture.test.ts` skip)
  - `@arcward/web`: `lint` `1,124` files (`642 ms`), `typecheck`, `build` (`7.51 s`), `test:node` **`310/310` files / `1,807/1,807` tests (`14.72 s`)**
  - `@arcward/collector`: `lint`, `typecheck`, `build`, `test:node` **`39/39` files / `316/316` tests (`16.83 s`)**
- **Full uncached `[chromium-slot]` workspace + Chromium check (`pnpm check --no-cache` on `b03ff05d1`, merged onto `origin/main` `3ca933555`):** **`pnpm check passed on b03ff05d1 in 112 s`**:
  - `19/19` repo checks (`9.3 s`)
  - `@arcward/sim`: `lint` `389` files (`589 ms`), `typecheck` PASS, `test:node` **`90 passed | 1 skipped (91)` files / `706 passed | 1 skipped (707)` tests (`24.14 s`)**, `test:browser` (Chromium, `0` cached) **`1 passed (1)` file / `3 passed (3)` tests (`3.63 s`)**
  - `@arcward/web`: `lint` `1,176` files (`1,374 ms`), `typecheck` PASS, `build` (`6.38 s`), `test:node` **`319/319` files / `1,866/1,866` tests (`23.01 s`)**, `test:browser` (`0` cached): `chromium-isolated` **`108 passed (108)` files / `323 passed (323)` tests (`30.01 s`)** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` files / `72 passed | 2 skipped (74)` tests (`11.83 s`)**
  - `@arcward/collector`: `lint`, `typecheck`, `build`, `test:node` **`40/40` files / `319/319` tests (`23.85 s`)**
