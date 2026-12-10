# 2026-12-10 — Cohesive 3-Panel Lore, Callouts & Universe-Chart Bundle (`ui/{script-decoder,survey-callouts,universe-chart}`)

**Agent:** `m2-world` (`antigravity gemini-4-neon`)
**Branch:** `antigravity/fix-ui-decoder-callouts-uchart-bundle-guards`

## What changed
Hardened three sibling lore, diegetic survey-callout & system-space chart panels inside `packages/ui/src/panels/{script-decoder,survey-callouts,universe-chart}/**` in one cohesive PR (per `#6694`):

1. **`packages/ui/src/panels/script-decoder/{types,panel,script-decoder.test}.ts`:**
   - Added `own()` (`Object.hasOwn`) guards across `sanitizeStroke`, `sanitizeBuilderGlyph`, and `normalizeScriptDecoderDetail` (blocking prototype-inherited fields across top-level, glyph, stroke, inscription, token, and event payloads).
   - Exported `MAX_SCRIPT_DECODER_TEXT_LEN = 120`, added zero-regex C0/DEL/C1 control-char stripping on all text fields, and normalized `-0 -> 0` on arc angles & inscription distances.
   - Fixed `formatScriptHistoryAge` rounding (`0.9996` -> `'1.00 Ga ago'` instead of `'1000 Ma ago'`) and capped astronomical overflow (`1e308` -> `'1000000.00 Ga ago'` & `'1,000,000,000,000 km'`).
   - Added 5th Clean View selector (`.aw-clean .aw-panel.aw-p-script-decoder`), switched dialog dimensions to `100dvw`/`86dvh`, upgraded `#aw-script-decoder-style` to `WeakMap`-ref-counted `acquireStyles`/`releaseStyles` with per-instance `ownsStyle` cleanup in `destroy()`, and isolated `dispatchAction`, pointer-lock/input hooks, and document listeners in `try/catch`.

2. **`packages/ui/src/panels/survey-callouts/{types,panel,survey-callouts.test}.ts`:**
   - Added `MAX_SURVEY_CALLOUT_TEXT_LEN = 128`, `sanitizeSurveyCalloutPin`, and `normalizeSurveyCalloutsDetail` (blocking prototype-inherited fields, arrays, non-finite `RingPos`, control chars, and unbounded `pins` arrays before projection or `calloutIconKind`).
   - Fixed missing Clean View parity: exported `SURVEY_CALLOUTS_CSS` with all 5 Clean View selectors (`.aw-clean`, `html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`) for both `.aw-panel.aw-p-survey-callouts` and `.aw-sc-root` (zero `!important`), added `doc.body?.classList.contains('aw-clean')` to `isCleanView()`, and observed `doc.body` in `cleanObserver`.
   - Isolated `readActiveView`, `requestAnimationFrame`/`cancelAnimationFrame`, `obs.event`, and listener registration/removal in `try/catch`, and cleaned `destroy()` (`slots.length = 0`, `el.replaceChildren()`, `el.hidden = true`, `mountedDom = false`).

3. **`packages/ui/src/panels/universe-chart/{types,panel,universe-chart.test}.ts`:**
   - Exported `MAX_UNIVERSE_TEXT_LEN = 128` and added zero-regex C0/DEL/C1 control-char stripping + length caps on system IDs, names, classes, addresses, and `statusMessage` (preserving `MAX_STATUS_MESSAGE_CHARS = 500`).
   - Added 5th Clean View selector (`.aw-clean .aw-panel.aw-p-universe-chart`), switched dialog width to `100dvw`, upgraded `#aw-universe-chart-style` to `WeakMap`-ref-counted `acquireStyle`/`releaseStyle` with `ownsStyle` cleanup in `destroy()`, and isolated pointer-lock/input hooks & document listeners in `try/catch`.

## Verification & Measurements
- `./node_modules/.bin/biome check packages/ui/src/panels/script-decoder/ packages/ui/src/panels/survey-callouts/ packages/ui/src/panels/universe-chart/`: **19 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- FULL `@arcward/ui` Node Vitest (`--project node`): **59/59 files, 273/273 PASS (`838 ms`)**
- Real Chromium Vitest (`--project chromium-isolated` `script-decoder`, `survey-callouts`, `universe-chart`): **3/3 files, 15/15 PASS (`1.61 s`)**:
  - `survey-callouts`: 3-pin update `raw=8.7 us, norm=8.7 us` (budget `200 us`)
  - `script-decoder`: `dormant=0.00004 ms` (budget `0.010 ms`), `active=0.00616 ms` (budget `0.150 ms`)
  - `universe-chart`: `dormant=0.00002 ms` (budget `0.010 ms`), `active=0.01733 ms` (budget `0.150 ms`)
