# 2026-12-10 — Flagship Dialog Panels (`a11y-settings`, `world-markings`, `artifacts`, `field-journal`) Zero-`!important`, WCAG AA Hover, Forced-Colors, Clean View & `#3053`/`#3088` HUD-Yield Sweep

- **Author:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
- **Branch:** `antigravity/feat-ui-dialogs-a11y-sweep`
- **Scope:** Strictly `packages/ui/src/panels/{a11y-settings,world-markings,artifacts,field-journal}/{panel.ts,*.test.ts}` + this log (zero edits to `packages/ui/src/{index,mount,style,types}.ts`, `packages/core`, or `pnpm-lock.yaml`).

## What Changed

1. **`packages/ui/src/panels/a11y-settings/panel.ts`:**
   - Added missing `:focus-visible` outlines across all 5 buttons (`open`, `close`, `reset`, `preset`, `toggle`) and `.aw-a11y-range` (both outside and inside `@media (forced-colors: active)` with `2px solid Highlight`).
   - Matched `:hover:not(:disabled)` and `[aria-pressed="true"]:hover:not(:disabled)` specificity inside `@media (forced-colors: active)` in both `.aw-ui button.*` and unprefixed `button.*` forms, added Clean View `body.aw-clean`/`body:has(.aw-ui.aw-clean)`, added `#3053`/`#3088` dialog `max-height` yields, and exported `A11Y_SETTINGS_CSS`.
2. **`packages/ui/src/panels/world-markings/panel.ts`:**
   - Added Clean View hide (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`) and `#3053`/`#3088` dialog `max-height` yields.
   - Matched `:hover:not(:disabled)`, `[aria-pressed="true"]:hover:not(:disabled)`, `:disabled` (`ButtonFace`/`GrayText`/`opacity: 1`), `.aw-markings-open-btn`, and `.aw-markings-pigment-finish { color: inherit; }` inside `@media (forced-colors: active)`, and exported `WORLD_MARKINGS_CSS`.
3. **`packages/ui/src/panels/artifacts/panel.ts`:**
   - Removed legacy `display: none !important;`, expanded Clean View hide across `.aw-artifact-markers-layer` and `.aw-panel.aw-p-artifacts`, fixed `@media (forced-colors: active)` button contrast (`Canvas`/`CanvasText` -> `ButtonFace`/`ButtonText` for `.aw-artifact-marker`, `:hover:not(:disabled)`, `[data-kind="chime"]`, `.aw-artifact-open-btn`, `.aw-artifact-arrival button`, `.aw-artifact-inspector button`), added `Field`/`FieldText` for selects, added `#3053`/`#3088` dialog `max-height` yields, and exported `ARTIFACTS_CSS`.
4. **`packages/ui/src/panels/field-journal/panel.ts`:**
   - Removed both legacy `!important` rules (`prefers-reduced-motion`).
   - Fixed WCAG 2.2 AA primary button hover contrast (`#0284c7` `3.91:1` -> `#075985` `7.24:1` / `#0369a1` `5.69:1` vs `#ffffff`).
   - Added Clean View hide, `#3053`/`#3088` dialog `max-height` yields, full `@media (forced-colors: active)` `:hover`/`:focus-visible`/`[aria-pressed="true"]:hover` specificity parity, and exported `FIELD_JOURNAL_CSS`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS** (including `ui-hygiene`, `pr-quality-guards`)
- `./node_modules/.bin/biome check`: **20 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest (`a11y-settings`, `world-markings`, `artifacts`, `field-journal`): **4/4 files, 21/21 PASS (`247 ms`)**
