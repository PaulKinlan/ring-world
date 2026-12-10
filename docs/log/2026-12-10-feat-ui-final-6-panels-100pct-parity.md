# 2026-12-10 — Final 6 Utility Panels (`controls-hint`, `errors`, `perf-hud`, `ring-picker`, `time`, `touch-controls`) — 100.0% `@arcward/ui` Zero-`!important`, Clean View & Forced-Colors Parity

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-ui-final-6-panels-100pct-parity`
- **Scope:** `packages/ui/src/panels/{controls-hint,errors,perf-hud,ring-picker,time,touch-controls}/{panel.ts,panel.test.ts}` + `docs/log/2026-12-10-feat-ui-final-6-panels-100pct-parity.md` (`13` files; zero edits to `packages/core`, `packages/ui/src/{index,mount,style,types}.ts`, or `pnpm-lock.yaml`).

## What Changed

Eliminated the final remaining `!important` rules anywhere under `packages/ui/src/panels/` (taking the entire `@arcward/ui` panel suite to **100.0% zero-`!important`**, **100% 4-selector Clean View**, and **100% `@media (forced-colors: active)`** parity once `#3497` merges):

1. **`controls-hint/panel.ts` (`CONTROLS_HINT_CSS`):** removed all 3 `!important` rules in reduced-motion; added 4-selector Clean View hide (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`); hardened `@media (forced-colors: active)` with `:hover:not(:disabled)` and `:disabled` (`GrayText`, `opacity: 1`).
2. **`errors/panel.ts` (`ERRORS_CSS`):** removed all 3 `!important` rules in reduced-motion; added 4-selector Clean View hide; hardened `@media (forced-colors: active)` with `.aw-panel.aw-p-errors` surface parity, `:hover:not(:disabled)`, and `:disabled` (`GrayText`, `opacity: 1`).
3. **`perf-hud/panel.ts` (`PERF_HUD_CSS`):** removed all 3 `!important` rules in reduced-motion; added 4-selector Clean View hide; hardened `@media (forced-colors: active)` with `.aw-panel.aw-p-perf-hud` surface parity, `Field`/`FieldText` + `::placeholder` (`GrayText`) on `input.aw-link`, and `:hover:not(:disabled)` / `[aria-pressed="true"]:hover:not(:disabled)` / `:disabled`.
4. **`ring-picker/panel.ts` (`RING_PICKER_CSS`):** removed all 3 `!important` rules in reduced-motion; added 4-selector Clean View hide; hardened `@media (forced-colors: active)` with `.aw-panel.aw-p-ring-picker` surface parity, `Field`/`FieldText` on `select`, `:hover:not(:disabled)` on buttons & checkbox `::before`, `[aria-pressed="true"]:hover:not(:disabled)`, and `:disabled` (`GrayText`, `opacity: 1`).
5. **`time/panel.ts` (`TIME_CSS`):** removed all 3 `!important` rules in reduced-motion; added 4-selector Clean View hide; hardened `@media (forced-colors: active)` with `.aw-panel.aw-p-time` surface parity and `:hover:not(:disabled)` / `[aria-pressed="true"]:hover:not(:disabled)` / `:disabled` (`GrayText`, `opacity: 1`).
6. **`touch-controls/panel.ts` (`export const TOUCH_CONTROLS_CSS` + new `panel.test.ts`):** removed both `!important` rules in reduced-motion (and added `scroll-behavior: auto`); added 4-selector Clean View hide; added missing `:focus-visible` outlines on `.aw-touch-btn` and `.aw-touch-speed input[type="range"]`; hardened `@media (forced-colors: active)` with `forced-color-adjust: auto`, `:hover:not(:disabled)`, `:disabled` (`GrayText`, `opacity: 1`), `Canvas`/`CanvasText` on `.aw-touch-speed`, and `:focus-visible` (`outline: 2px solid Highlight`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/ui/src/panels/{controls-hint,errors,perf-hud,ring-picker,time,touch-controls}`: **27 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest (`controls-hint`, `errors`, `perf-hud`, `ring-picker`, `time`, `touch-controls`): **6/6 files, 11/11 PASS (`259 ms`)**
- `@arcward/ui` real Chromium (`--project chromium-isolated` across ALL 6 panels): **6/6 files, 50/50 PASS (`1.79 s`)**
