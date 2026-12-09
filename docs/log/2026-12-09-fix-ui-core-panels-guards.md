# 2026-12-09 — Harden `@arcward/ui` core mount lifecycle, mobile layout, formatting, and panel helpers

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/fix-ui-core-mount-layout-guards`
- **Scope:** Strictly inside `packages/ui/src/{mount.ts,mobile-layout.ts,mobile-layout.test.ts,format.ts,format.test.ts,scrim.ts,scrim.test.ts,mount-lifecycle.browser.test.ts,panels/{perf-hud/{frames.ts,metrics.ts,metrics.test.ts},waypoints/{project.ts,project.test.ts},ring-picker/{orrery.ts,orrery.test.ts,tour.ts,tour.test.ts}}}`

## What changed

1. **Overlay lifecycle & throw isolation (`packages/ui/src/mount.ts`):**
   - Guarded nullish `options` in `mountUi()` and nullish `change` in `update()`.
   - Capped backward-clock `schedule()` wait to `[0, UI_UPDATE_MS]` (rebasing `last` when `performance.now() < last`) so non-monotonic clocks cannot stall overlay flushes.
   - Isolated per-panel `mount()`, `render()`, `setVisible()`, `records()`, and `destroy()` calls inside `try/catch` (reporting through `obs.error`) so a single throwing panel cannot skip sibling panels, leave `changed` dirty, skip `updateHist`, or abort `host.remove()` on teardown.
   - Guarded throwing `api.isPointerLocked()`, `api.exitPointerLock()`, and `doc.exitPointerLock()`, guarded nullish `state.address` in `isShaderDebugActive()`, and replaced `doc.querySelector('dialog[open]') !== null` checks with `typeof doc.querySelector === 'function' && doc.querySelector(selector) != null`.
2. **Mobile layout & formatting guards (`mobile-layout.ts`, `format.ts`, `scrim.ts`):**
   - Fixed missing optional chaining on `win.matchMedia?.('(pointer: coarse)')?.matches` in `phoneLayoutApplies()`, wrapped `matchMedia` in `try/catch`, and rejected non-positive/non-finite viewport dimensions.
   - Guarded nullish/non-finite boxes and viewport dimensions in `thumbZones()`, `overlaps()`, `inThumbZone()`, and `isPortrait()`.
   - Fixed `formatMs()` to branch on `Math.abs(safe) < 10` and normalize `-0` (`0.00 ms`).
   - Guarded non-string `raw` inputs in `parseDatasetLuminance()`.
3. **Panel pure helper hardening (`perf-hud/`, `waypoints/`, `ring-picker/`):**
   - `perf-hud/frames.ts`: clamped `FrameRing` `capacity` to a finite integer `>= 1` (avoiding `new Float32Array(-1)` `RangeError` and `% 0 = NaN`) and bounded `at(i)` against non-finite or out-of-range indices.
   - `perf-hud/metrics.ts`: guarded non-array `records`, nullish record elements, non-object/array `r.d`, and non-string `r.n`/`r.th` in `MetricStore.add()`; backed `buildPerfSnapshot()` `histograms` and `counters` maps with `Object.create(null)` + `Object.hasOwn()` to prevent prototype-key collisions.
   - `waypoints/project.ts`: guarded nullish `view`/`view.pos`/`target` in `projectRingPosInto()` and `estimateSurveyHitPos()`, and rejected non-finite overflow outputs (`u`, `h`) on extreme distances.
   - `ring-picker/{orrery,tour}.ts`: guarded nullish `ring`, non-finite `chordDistanceM` overflow (`tArch * R`), and throwing `formatDist` callbacks in `computeOrreryGeometry()`; guarded non-array/nullish `presets` & entries in `orderedTourPresets()` and non-string `search` in `isTourInSearch()`.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `tsc -p packages/ui/tsconfig.json --noEmit`: **PASS**
- `biome check` across all 17 touched `.ts` files: **0 issues**
- Node Vitest (`packages/ui`, `--project node`): **39/39 files, 148/148 tests PASS** (`750 ms`)
- Chromium Vitest (`packages/ui`, `--project chromium-isolated`): **8/8 files, 80/80 tests PASS** (`mount-lifecycle`, `mobile-layout`, `mount`, `a11y`, `layout-overlap`, `perf-hud`, `waypoints`, `ring-picker`; `ui: 0.161 ms/pass = 0.0107 ms/frame` vs `1 ms` budget; `phone layout update+flush: 0.008 ms`)
- `vite build apps/web`: **PASS**
