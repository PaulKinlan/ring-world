# 2026-12-10 — Harden `ui/survey-readout` shared `/w/` URLs, origin validation, overflow-safe wrap, prototype/control-char guards & IME/hook isolation

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-survey-readout-shared-url-proto-guards`

## What I did

Hardened `packages/ui/src/panels/survey-readout/{format.ts,theodolite.ts,panel.ts}`:

1. **`format.ts`:**
   - Exported `MAX_SURVEY_TEXT_LEN = 128` and added `sanitizeSurveyText` (strips C0/C1/DEL control chars, normalizes whitespace, bounds length without regex control-char lint issues).
   - Guarded `formatMaterial` with `Number.isFinite` and `Object.hasOwn(MATERIAL_NAMES, id)` (returns `'Unknown'` for non-finite/prototype keys).
   - Guarded `formatSurveyKind` water-kind labels with `Object.hasOwn(WATER_KIND_NAMES, ...)` + sanitized fallback.
   - Guarded `formatSurveyReadout` artificial fault lookup (`Object.hasOwn(ARTIFICIAL_FAULT_NAMES, ...)`), non-finite `segmentNumber`/`conditionPct`, non-finite `feature.nameSeed`, and control-char/oversized `sector` names.
2. **`theodolite.ts`:**
   - Fixed `buildSurveyPointUrl` dropping `address.shared` (`/w/` shared worlds now preserve `/w/<ring>/<sector>` instead of silently downgrading to `/r/`).
   - Added strict `http:`/`https:` origin validation (`parseHttpOrigin`) so `javascript:`, `data:`, `file:`, `'null'`, and malformed origins return `null` instead of throwing or producing unsafe links.
   - Added `isFiniteRingPos` and overflow-safe `safeDeltaPosS` (preserving exact `deltaPosS` fast-path on canonical quantised rings while handling non-quantised `C` and extreme `ts0 = 1e305` without throwing or returning `NaN`) for both `buildSurveyPointUrl` and `computePinDelta`.
   - Exported `MAX_SURVEY_PINS_LIMIT = 64` and guarded `pushSurveyPin` against non-array history and unbounded `max`; hardened `lookToRadians` and `computeLocalSectorPinDelta`.
3. **`panel.ts`:**
   - Completed the 5th Clean View CSS selector (`.aw-clean .aw-panel.aw-p-survey-readout`, zero `!important`).
   - Added IME composition guards (`e.isComposing || e.keyCode === 229`) on both `copyField` Escape and document `KeyM` handlers, plus ARIA modal dialog (`[role="dialog"][aria-modal="true"]:not([hidden])`) and full Clean View root checks on `KeyM`.
   - Isolated `api.readViewSnapshot`, `api.getSurveyHitPos`, `api.setWaypoint`, `api.repairArtificialSegment`, and `win.location.origin` access in `try/catch` so throwing host hooks never break rendering or emit false toasts.
4. **Tests:** Added regression tests across `format.test.ts`, `theodolite.test.ts`, and `panel.test.ts`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/survey-readout/` — `7` files, `0` issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `57/57` files, `255/255 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/survey-readout/panel.browser.test.ts` — `1/1` file, `7/7 PASS` (`113 ms`)
