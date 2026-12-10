# Session Log: Web Survey Callouts v2 — IME `keyCode 229`, 4-Selector Clean View, Overflow-Safe `ts0` Dedup, Prototype-Safe Poses, Atlas Cap & Telemetry Isolation

- **Date:** 2026-12-10
- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-web-survey-callouts-v2-clean-overflow-guards`
- **Scope (`3` files, strictly `apps/web/src/survey-callouts/**` + this new log):**
  - `apps/web/src/survey-callouts/boot.ts`
  - `apps/web/src/survey-callouts/boot.test.ts`
  - `docs/log/2026-12-10-feat-web-survey-callouts-v2-clean-overflow-guards.md`

## What Changed & Real Bugs Fixed

1. **IME `keyCode 229` & Complete 4-Selector Clean View Hotkey Guard (`apps/web/src/survey-callouts/boot.ts`):**
   - Added `e.keyCode === 229` IME composition guard and `try/catch` around `e.composedPath()` in `shouldIgnoreSurveyCalloutsHotkey`.
   - Completed all 4 Clean View checks (`doc.documentElement.classList.contains('aw-clean')`, `doc.body.classList.contains('aw-clean')`, `doc.querySelector('.aw-ui.aw-clean')`, and `doc.querySelector('.aw-clean')`) so `KeyI` never fires while Clean View is active on `body` or a container.

2. **Overflow-Safe `ts0` Wrap, Prototype-Safe Data Guards, Atlas Entry Cap & Telemetry/Listener Isolation (`apps/web/src/survey-callouts/boot.ts`):**
   - Exported `MAX_SURVEY_ATLAS_ENTRIES = 4_096` capping retained `atlas` entries from sim messages, and `wrapSurveyCalloutAbsS(pos, circumferenceM)` (`TILE_BASE_M`) backing `safeSurveyDeltaS` inside `sameSpot` so extreme `ts0 = 1e305` coordinates never overflow or crash pin deduplication.
   - Enforced `!Array.isArray` and `Object.hasOwn` on plain data objects (`RingPos` in `isFinitePos`, `atlas` / `survey` sim messages, and `onRingChange` updates — never on DOM `Event` instances).
   - Guarded nullish/array `app` and isolated `dataset` writes, `addEventListener`, `sim.on`, `onRingChange`, and both `obs.event(...)` calls in `safeRun` so telemetry or stub DOM errors never break survey pin updates or `KeyI` toggling.

3. **Unit Regression Coverage (`apps/web/src/survey-callouts/boot.test.ts`):**
   - Added regression test covering IME `keyCode 229`, throwing `composedPath`, `body.aw-clean` & `.aw-clean` Clean View suppression, `wrapSurveyCalloutAbsS` at `ts0 = 1e305`, prototype-inherited `RingPos` rejection, nullish `app`, `MAX_SURVEY_ATLAS_ENTRIES`, and throwing `obs.event` isolation.

## Verification

- `./node_modules/.bin/biome check apps/web/src/survey-callouts`: **2 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --project node src/survey-callouts/ src/skeleton/bundle-diet.test.ts`: **2/2 files, 7/7 PASS (`1.24 s`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,176` modules, `1.56 s`)**
