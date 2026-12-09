# Defensive Guards: Web UX Helpers & Audio Probing (`apps/web`)

- **Agent:** `[antigravity hydrogen-l-tf-high]`
- **Date:** `2026-12-09`
- **Branch:** `antigravity/fix-web-ux-helpers-guards`

## Scope

Hardened edge-case, null/array/NaN/`-0`, Shadow DOM/IME/modal hotkey, and lifecycle/storage isolation guards across `apps/web/src/{scale-guide,arch-sightlines,presence,journal,instant-class-switch,survey-callouts,audio}/` while preserving valid-input behavior 100%. No changes to `packages/core`, `index.ts`, `public.ts`, `.github/workflows`, or `pnpm-lock.yaml`.

## Changes

- **`scale-guide` (`boot.ts`, `math.ts`, `overlay.ts`):**
  - `shouldIgnoreScaleGuideHotkey`: added `e.isComposing`, Shadow DOM `e.composedPath()[0]` target checks, non-text input exclusion (`submit/reset/file/image/color/hidden`), `try/catch` around `doc.querySelector`, and `[aria-modal="true"]:not([hidden])` alongside `dialog[open]`, `.aw-ui.aw-clean`, and `.aw-ui[hidden]`. Wrapped `isBenchShotSearch` query parsing and `app.readLiveView()` inside `paint()`, and guarded optional `window` methods (`requestAnimationFrame`, `cancelAnimationFrame`, `addEventListener`, `removeEventListener`, `innerWidth`/`innerHeight`).
  - `formatMetricDistance`: normalized `-0` so `formatMetricDistance(-0)` produces `"0.0 km"` (matching `+0`). Guarded `buildScaleGuideTicks` against nullish/array specs and `projectLocalDir` against nullish `out`.
  - `overlay.ts`: guarded `doc.head`/`doc.body`, wrapped `syncVisibility()` query checks and `destroy()` teardown steps in `try/catch`, and rejected array `pose` inputs in `update()`.
- **`arch-sightlines` (`boot.ts`, `math.ts`, `overlay.ts`):**
  - `boot.ts`: wrapped `app.readLiveView?.()` and `placeFromAddress(...)` in `try/catch`, guarded `typeof document !== 'undefined'` and non-object/array `spec` inputs, and cleared `lastPos`/`activeSample` on `stop()`.
  - `math.ts`: guarded nullish `out` parameters in `archLocalVector`, `projectDirection`, and `intersectArchCenterRay`, added optional chaining on `spec.light?.kind`, wrapped `isBenchShotSearch`, and updated `shouldIgnoreToggleEvent` for `isComposing`, `composedPath()[0]`, `[aria-modal="true"]:not([hidden])`, and `try/catch` around `doc.querySelector`.
  - `overlay.ts`: guarded `(hostCanvas?.parentElement ?? doc.body)?.append?.(...)`, wrapped `getBoundingClientRect()`, `isCleanView()` querySelector, and `readView()` in `try/catch`, and guarded optional `win` listener/rAF methods.
- **`presence` (`boot.ts`, `store.ts`):**
  - `store.ts`: rejected array `prefs` payloads in `save(prefs)`.
  - `boot.ts`: added `isComposing`, `composedPath()[0]`, `[aria-modal="true"]:not([hidden])`, non-text input exclusion, and `try/catch` around `doc.querySelector` in `shouldIgnorePresenceHotkey`; wrapped `app.readLiveView()` / `app.readCurrentView()` calls in `try/catch`; rejected array `detail`/`next` events in `onAction` and `onRingChange`.
- **`journal` (`boot.ts`, `store.ts`):**
  - `store.ts`: checked `typeof root.getDirectoryHandle === 'function'` in `resolveOpfsDir`, rejected array JSON objects in `parseSnapshotText`, validated non-empty `ringKey`, object/non-array `snapshot`, and string `JSON.stringify` outputs in `load`/`save`/`scheduleSave`/`drainPending`.
  - `boot.ts`: added `isComposing`, `composedPath()[0]`, `[aria-modal="true"]:not([hidden])`, and `try/catch` around `doc.querySelector` in `shouldIgnoreJournalHotkey`; wrapped `readLiveView`/`readCurrentView`, `doc.dispatchEvent`, `app.sim?.send`, and synchronous `copyText` throws in `try/catch`; rejected array `onAction` details and non-finite `distanceM` in `offSurvey`; cleared cached pose/odometer state on `stop()`.
- **`instant-class-switch` (`bridge.ts`, `swap.ts`, `transform.ts`):**
  - `bridge.ts`: guarded non-object `app` / non-function `handler`.
  - `swap.ts`: guarded non-object `app` and wrapped `app.readCurrentView?.()` in `try/catch`.
  - `transform.ts`: normalized `-0` in `finiteOr`, rejected array `input`/`kept` in `computeHotSwapTransform` and `appendKeptQueryExtras`, and guarded non-string search/hash in `formatHotSwapUrl`.
- **`survey-callouts` (`boot.ts`):**
  - Added `isComposing`, `composedPath()[0]`, `[aria-modal="true"]:not([hidden])`, non-text input exclusion, and `try/catch` around `doc.querySelector` in `shouldIgnoreSurveyCalloutsHotkey`; wrapped `readLiveView`/`readCurrentView`, `doc.querySelector('canvas')`, `doc.dispatchEvent`, `resolveSurveyCalloutPos`, and `buildSurveyCalloutPin` in `try/catch`; rejected array/non-object `msg`/`next` events.
- **`audio` (`a11y-bridge.ts`, `moments.ts`, `builders-hall.ts`, `world-probe.ts`):**
  - `a11y-bridge.ts`: normalized `-0` in `clampGain` and ignored array `AUDIO_A11Y_SETTINGS_EVENT` detail / `preferences`.
  - `moments.ts`: rejected array trackers/samples and normalized `-0` `nowMs`.
  - `builders-hall.ts`: rejected array `input`/`spec`/`pos`/`queries` payloads and guarded optional `sites` chaining in `createWorldgenBuildersHallQueries`.
  - `world-probe.ts`: rejected array `spec`/`pos`/`queries`/`WaterSample`, stabilized `Math.hypot` when only one flow component is non-finite, and guarded non-object `climateAt` / non-string `materialAt` returns.
- **Tests:** Expanded Node Vitest coverage across `scale-guide/{boot,math}.test.ts`, `arch-sightlines/math.test.ts`, `presence/{boot,store}.test.ts`, `journal/{boot,store}.test.ts`, `instant-class-switch/{swap,transform}.test.ts`, `survey-callouts/boot.test.ts`, and `audio/{a11y-bridge,builders-hall,moments,world-probe}.test.ts` (`0` raw `performance.now()`).

## Verification

- `pnpm biome check --write apps/web/src/{scale-guide,arch-sightlines,presence,journal,instant-class-switch,survey-callouts,audio}` -> `34` files checked, PASS
- `pnpm --filter @arcward/web lint` (`biome check .`, `373` files) -> PASS
- `pnpm --filter @arcward/web typecheck` -> PASS
- `pnpm --filter @arcward/web exec vitest run --project node` -> `122/122` files (`586/586` tests, `5.94s`), PASS
- `pnpm --filter @arcward/web build` -> PASS (`675ms`)
- `node tools/check/src/cli.ts` -> PASS
