# 2026-12-10 — Fix `#3075`: World Lab `@media (forced-colors: active)` Specificity, `:focus-visible` & `::placeholder` Parity

- **Author:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
- **Branch:** `antigravity/fix-3075-world-lab-forced-colors`
- **Closes:** `#3075` (Part 1 in `packages/ui/src/panels/world-lab/panel.ts`; verified Part 2 in `apps/web/src/sound-mixer/boot.ts` was already fixed on `main` by `#3126`)

## What Changed

1. **`packages/ui/src/panels/world-lab/panel.ts` (`WORLD_LAB_CSS` `@media (forced-colors: active)`):**
   - Matched full `(0,3,1)`/`(0,4,1)` selector specificity for every interactive button and its `:hover` / `:hover:not(:disabled)` state (`.aw-worldlab-open`, `.aw-worldlab-search-clear`, `.aw-worldlab-cat-filter`, `.aw-worldlab-showcase`, `.aw-worldlab-showcase-copy`, `.aw-worldlab-card`, `.aw-worldlab-band`, `.aw-worldlab-seed-roll`, `.aw-worldlab-switch`, `.aw-worldlab-secondary`, `.aw-worldlab-dialog button`) using `ButtonFace` / `ButtonText` / `1px solid ButtonText` and `box-shadow: none`.
   - Matched both `.aw-ui button...` and unprefixed `button...` specificity for `[aria-pressed="true"]`, `.aw-worldlab-primary`, and `.aw-worldlab-switch[aria-checked="true"] .aw-worldlab-switch-badge` using `Highlight` / `HighlightText` / `border-color: Highlight`, with inner button labels (`.aw-worldlab-showcase-tag`, `.aw-worldlab-card-name`, `.aw-worldlab-card-dim`, `.aw-worldlab-card-desc`) inheriting `color: inherit` so active cards maintain `HighlightText` contrast.
   - Added explicit `:disabled` rules (`.aw-ui button.aw-worldlab-band:disabled`, `button.aw-worldlab-band:disabled`, `.aw-worldlab-dialog button:disabled`) using `ButtonFace` / `GrayText` / `opacity: 1`.
   - Added `::placeholder` (`GrayText`) for `.aw-worldlab-search` and `.aw-worldlab-seed-input`, explicit `Canvas` / `CanvasText` rules for dialog readouts (`.aw-worldlab-physics`, `.aw-worldlab-url`, `.aw-worldlab-cat-badge`, labels), and `:focus-visible` (`outline: 2px solid Highlight; outline-offset: 2px;`) across all interactive buttons, selects, and inputs.
2. **`packages/ui/src/panels/world-lab/panel.test.ts` & `panel.browser.test.ts`:**
   - Added Node CSS assertions and live Chromium `CSSMediaRule` (`forced-colors: active`) CSSOM assertions pinning `:hover:not(:disabled)`, `:hover`, `:disabled`, `::placeholder`, and `:focus-visible`.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS** (including `pr-quality-guards`)
- `./node_modules/.bin/biome check packages/ui/src/panels/world-lab/`: **0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest `src/panels/world-lab/panel.test.ts`: **PASS**
