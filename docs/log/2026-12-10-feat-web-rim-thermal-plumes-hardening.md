# 2026-12-10 — Web Rim & Thermal Plumes Hardening Bundle (`rim-launch-plumes`, `rim-wall-plumes`, `rim-spires`, `thermal-plumes`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm builder `markings-ui`)
- **Branch:** `antigravity/feat-web-rim-thermal-plumes-hardening`
- **Scope (`14` files, `10 M` + `4 A`):**
  - `apps/web/src/rim-launch-plumes/{boot,render-bridge,rim-launch-plumes.test}.ts` (brand-new 3-test suite)
  - `apps/web/src/rim-wall-plumes/{boot,render-bridge,rim-wall-plumes.test}.ts` (brand-new 3-test suite)
  - `apps/web/src/rim-spires/{boot,render-bridge,rim-spires.test}.ts` (brand-new 3-test suite)
  - `apps/web/src/thermal-plumes/{sampler,boot,render-bridge,plumes.test}.ts`
  - `docs/log/2026-12-10-feat-web-rim-thermal-plumes-hardening.md`

## Real Bugs Fixed & Hardening
1. **`apps/web/src/thermal-plumes/`:**
   - **Overflow bug at extreme `ts0 = 1e305`:** `sampler.ts` previously called raw `deltaPosS(viewPos, col.pos, C)`, which overflows to `Infinity`/`NaN` at extreme tile indices (`ts0 = 1e305`). Exported overflow-safe `safeThermalPlumeDeltaS(from, to, circM)` using modular `TILE_BASE_M` reduction with `-0 -> 0` normalization, hardened `isFinitePos` with `!Array.isArray` + `Object.hasOwn`, and isolated `collectThermalColumns` in `try/catch`.
   - **HUD lifecycle, CSS & Clean View (`boot.ts`):** exported `THERMAL_PLUMES_HUD_CSS` with complete 5-selector Clean View (preserving `body:has(.aw-ui.aw-clean) .aw-tp-hud` verbatim), `box-sizing: border-box`, `@media (max-width: 600px)` clamp + `min-height: 36px` touch targets, `forced-color-adjust: auto` inside `@media (forced-colors: active)`, zero `!important`; upgraded stylesheet lifecycle to `WeakMap<Document, number>` ref-counted `acquireStyles`/`releaseStyles`; added full `composedPath()` walk in `shouldIgnoreThermalPlumesKeyEvent`, `visibilitychange` rAF pause/resume, post-`stop()` `refreshNow()` guard, nullish/array `opts` guard, and `try/catch` isolation across `ringKey`/`sharedMainRingContext`/`readCurrentView`/`obs.event`/teardown.
   - **Render bridge (`render-bridge.ts`):** exported `MAX_THERMAL_PLUMES_RING_KEY_CHARS = 256` & `isThermalPlumesPortMessage`, enforced `!Array.isArray` + `Object.hasOwn` across plain payloads/items/port messages, sanitized outgoing sender payloads, and isolated `baseHooks`/`obs.error`.
2. **`apps/web/src/rim-launch-plumes/`:**
   - Fixed `onPlumesStateEvent` not syncing `reducedMotion` from `detail` (unlike `setOverride`), fixed unhandled `app.started` rejection (`Promise.resolve(app.started).then(...).catch(() => {})`), guarded nullish/array `opts`/`patch`/`detail` with `Object.hasOwn`, normalized `-0 -> 0`, exported `MAX_RIM_LAUNCH_PLUMES_RING_KEY_CHARS = 256` & `isRimLaunchPlumesPortMessage`, isolated `baseHooks`/`obs.error`/teardown, and added brand-new 3-test `rim-launch-plumes.test.ts`.
3. **`apps/web/src/rim-wall-plumes/`:**
   - Fixed unhandled `app.started` rejection, guarded nullish/array `opts`/`patch`/`detail` with `Object.hasOwn`, exported `MAX_RIM_WALL_PLUMES_RING_KEY_CHARS = 256` & `isRimWallPlumesPortMessage`, isolated `baseHooks`/`obs.error`/teardown, and added brand-new 3-test `rim-wall-plumes.test.ts`.
4. **`apps/web/src/rim-spires/`:**
   - Fixed `onPortMessage` bypassing `sanitizeRimSpiresConfig(raw)` and unhandled `app.started` rejection, guarded nullish/array `opts` & plain payloads with `Object.hasOwn`, exported `MAX_RIM_SPIRES_RING_KEY_CHARS = 256` & `isRimSpiresPortMessage`, isolated `baseHooks`/`obs.error`/teardown, and added brand-new 3-test `rim-spires.test.ts`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/rim-launch-plumes apps/web/src/rim-wall-plumes apps/web/src/rim-spires apps/web/src/thermal-plumes`: **13 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/rim-launch-plumes/ src/rim-wall-plumes/ src/rim-spires/ src/thermal-plumes/ src/skeleton/bundle-diet.test.ts`): **5/5 files, 16/16 PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules, `1.14 s`)**
