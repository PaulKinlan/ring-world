# 2026-12-10 — Web Navigation, Compass, Mini-Map & Controls Guide Hardening Bundle (`ring-minimap`, `quick-jump`, `audio-compass`, `controls-guide`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm builder `markings-ui`)
- **Branch:** `antigravity/feat-web-nav-compass-minimap-hardening`
- **Scope (`12` files, `11 M` + `1 A`):**
  - `apps/web/src/ring-minimap/{pins,boot,ring-minimap.test}.ts`
  - `apps/web/src/quick-jump/{target,boot,target.test}.ts`
  - `apps/web/src/audio-compass/{radar,boot,audio-compass.test}.ts`
  - `apps/web/src/controls-guide/{boot,controls-guide.test}.ts`
  - `docs/log/2026-12-10-feat-web-nav-compass-minimap-hardening.md`

## Real Bugs Fixed & Hardening
1. **`apps/web/src/ring-minimap/{pins,boot}.ts`:**
   - Exported exact modular `wrapMinimapPinAbsS(pos, circ)` (`TILE_BASE_M` + `mulModFinite`, `-0 -> 0`) replacing raw `absS(safePos)` in `projectTacticalPinToSvg` (fixing `ts0 = 1e305` overflow) + nullish/array `spec`/`pos` guards.
   - Enforced `Object.hasOwn` across `readRingPos` and all 4 tactical event parsers in `parseMinimapTacticalEvent` (`shelter`, `beacon`, `fauna`, `transit`), plus `!Array.isArray` guards in `pruneExpiredMinimapPins`, `upsertMinimapTacticalPin`, and `formatMinimapPinsSummary`.
   - Upgraded `RING_MINIMAP_CSS` `100vw -> 100dvw` and `100vh -> 100dvh`; hardened `attachRingMinimap` `safeOpts` (`!Array.isArray`, finite `[50, 60_000]` `refreshMs`), skipped background interval refreshes when `doc.hidden === true`, and added DOM-safe `.unref?.()` to `setInterval`/`setTimeout`.
2. **`apps/web/src/quick-jump/{target,boot}.ts`:**
   - Upgraded `wrapQuickJumpAbsS` to exact modular `mulModFinite` + nullish/array `pos` guard; added `!Array.isArray` guards to `resolveQuickJumpOptionBPairs`, `isQuickJumpPosOnOptionBWindow`, `isFiniteRingPos`, `isValidRingDimensions`, and `intersectArchCylinder`.
   - Added `safeOpts` (`0` raw `opts.` leaks), `Promise.resolve(app?.started)`, DOM-safe `.unref?.()` on `fadeTimer`, and `try/catch` isolation on `readLiveView`, `sim.send`, and `obs.event`.
3. **`apps/web/src/audio-compass/{radar,boot}.ts`:**
   - **Real Option B `NaN` overflow bug fixed (`radar.ts`):** exported overflow-safe `wrapAudioCompassAbsS(pos, circ)` (`TILE_BASE_M` + `mulModFinite`, `-0 -> 0`) replacing raw `absS(pos)` in `resolveAudioCompassHabitatStatus` (which produced `"Land Strip NaN/3"` at `ts0 = 1e305`), added trimmed lowercase `'wrecked'` support, and capped `resolveAudioCompassOptionBBandPairs` at `12` pairs with `!Array.isArray(spec)`.
   - Enforced `Object.hasOwn` across `parseAudioCompassShelterDetail`, `parseAudioCompassBeaconDetail`, `parseAudioCompassFaunaCallDetail`, `parseAudioCompassTransitRelayDetail`, and `parseAudioCompassWeatherDetail`.
   - Replaced module-level `activeStyleRefs` counter with per-document `WeakMap<Document, number>`, upgraded `AUDIO_COMPASS_HUD_CSS` `100vw -> 100dvw` & `100vh -> 100dvh`, added `safeOpts` (`0` raw `opts.` leaks), bounded storage read + `Object.hasOwn` on `reducedMotion`, and added DOM-safe `.unref?.()` on `copyResetTimer`.
4. **`apps/web/src/controls-guide/boot.ts`:**
   - Replaced single-instance `ownsStyleEl` boolean with per-document `WeakMap<Document, number>` style ref-counting (`acquireControlsGuideStyle`/`releaseControlsGuideStyle`).
   - Upgraded `CONTROLS_GUIDE_CSS` `100vw -> 100dvw`, added `safeOpts` (`0` raw `opts.` leaks), DOM-safe `.unref?.()` on `copyResetTimer`, and `try/catch` isolation on `obs.event` and every cleanup step in `stop()`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/ring-minimap apps/web/src/quick-jump apps/web/src/audio-compass apps/web/src/controls-guide`: **19 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/ring-minimap/ src/quick-jump/ src/audio-compass/ src/controls-guide/ src/skeleton/bundle-diet.test.ts`): **6/6 files, 42/42 PASS (`1.32 s`)**
- Real Chromium Vitest (`src/ring-minimap/ring-minimap.browser.test.ts src/quick-jump/boot.browser.test.ts src/audio-compass/audio-compass.browser.test.ts src/controls-guide/controls-guide.browser.test.ts`): **4/4 files, 12/12 PASS (`1.59 s`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules, `1.18 s`)**
