# 2026-12-10 — Milestone #120: Exploration & Wayfinding Bundle Hardening (`overlooks`, `survey-callouts`, `scenic-tour`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm builder `markings-ui`)
- **Branch:** `antigravity/feat-web-exploration-wayfinding-milestone-120`
- **Scope (`9` files, `8 M` + `1 A`):**
  - `apps/web/src/overlooks/{boot,boot.test}.ts`
  - `apps/web/src/survey-callouts/{boot,boot.test}.ts`
  - `apps/web/src/scenic-tour/{routes,director,boot,scenic-tour.test}.ts`
  - `docs/log/2026-12-10-feat-web-exploration-wayfinding-milestone-120.md`

## Real Bugs Fixed & Hardening
1. **`apps/web/src/overlooks/boot.ts`:**
   - Upgraded `OVERLOOK_HUD_CSS` from `100vw` to `100dvw` (`max-width: calc(100dvw - 24px)`).
   - Upgraded `wrapOverlookAbsS` to exact modular `mulModFinite` (finite at `ts0 = 1e305` even with huge `circumferenceM`, `-0 -> 0`, nullish/array `pos` guard) and added overflow-safe `safeOverlookDeltaS` fallback in `pickNextOverlookIndex`.
   - Added `!Array.isArray` guards to `resolveOverlookOptionBPairs`, `isOverlookPosInOptionBWindow`, `snapOverlookPosToLandStrip`, `isFinitePos`, and `pickNextOverlookIndex`.
   - Hardened `shouldIgnoreOverlookHotkey` (nullish `ev` guard, full `composedPath()` walk inside `try/catch`, `.aw-clean` selector alongside `.aw-ui.aw-clean`).
   - Added `safeOpts` (`0` raw `opts.` leaks), `Promise.resolve(app?.started)`, and `try/catch` isolation around `app.readLiveView`, `app.sim.send`, and `obs.event`.
2. **`apps/web/src/survey-callouts/boot.ts`:**
   - Fixed nullish `attachSurveyCallouts(app, null)` crash via `safeOpts` (`0` raw `opts.` leaks).
   - Upgraded `wrapSurveyCalloutAbsS` to exact modular `mulModFinite` + nullish/array `pos` guard + `-0 -> 0`.
   - Hardened `shouldIgnoreSurveyCalloutsHotkey` to walk the full `composedPath()` array.
3. **`apps/web/src/scenic-tour/{routes,director,boot}.ts`:**
   - **`routes.ts`:** upgraded `wrapScenicAbsS` to exact modular `mulModFinite` + nullish/array `pos` guard; added `!Array.isArray(spec)` guards in `normalizeOptionBBandPairs`, `isScenicPosOnOptionBWindow`, and `classifyScenicWorldKind`; hardened `buildScenicTourShareUrl` & `buildScenicTourRoute` with `safeOpts`, C0/DEL/C1 control-char rejection on `baseHref`/`pathname`, and `-0 -> 0` normalization.
   - **`director.ts`:** fixed `NaN` `goTo(NaN)` crash and invalid `opts.pace` (`'toString'`) `NaN` step multiplier via `normalizeScenicPace` & finite index normalization; added overflow-safe `safeScenicDeltaS` and empty-stops/non-finite guards in `interpolateTourPose`; added `safeOpts`.
   - **`boot.ts`:** fixed real `tickMs: NaN` busy-loop bug (`Math.max(30, Math.floor(NaN)) === NaN`) via finite `[30, 60_000]` clamp; added hidden-tab `isDocHidden(doc)` skip + DOM-safe `.unref?.()` on `setInterval`/`setTimeout`; upgraded `SCENIC_TOUR_CSS` `100vw -> 100dvw`; walked full `composedPath()` in `isAnyEditableTarget`; added `safeOpts` (`0` raw `opts.` leaks) and `try/catch` isolation across sim/event/teardown calls.

## Verification
- `./node_modules/.bin/biome check apps/web/src/overlooks apps/web/src/survey-callouts apps/web/src/scenic-tour`: **10 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/overlooks/ src/survey-callouts/ src/scenic-tour/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 28/28 PASS (`830 ms`)**
- Real Chromium Vitest (`--root apps/web --project chromium-isolated src/overlooks/boot.browser.test.ts src/scenic-tour/scenic-tour.browser.test.ts`): **2/2 files, 7/7 PASS (`1.40 s`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules, `1.45 s`)**
