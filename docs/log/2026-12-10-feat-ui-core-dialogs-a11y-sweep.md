# 2026-12-10 — Core UI Panels (`atlas`, `flag-hub`, `presence`, `share`) Zero-`!important`, Forced-Colors, Clean View & `#3053`/`#3088` HUD-Yield Sweep

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/feat-ui-core-dialogs-a11y-sweep`
- **Scope:** `packages/ui/src/panels/{atlas,flag-hub,presence,share}/{panel.ts,*.test.ts}` + `docs/log/2026-12-10-feat-ui-core-dialogs-a11y-sweep.md` (`9` files; zero edits to `packages/core`, `packages/ui/src/{index,mount,style,types}.ts`, or `pnpm-lock.yaml`).

## What Changed

1. **`atlas/panel.ts` (`export const ATLAS_CSS`):**
   - Removed `!important` from `@media (prefers-reduced-motion: reduce)` (`transition: none; animation: none; scroll-behavior: auto;`).
   - Added complete 4-selector Clean View hide (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`) and `#3053`/`#3088` progressive `:where(body:has(...))` `max-height` HUD-yield tiers (`100dvh - 140px` down to `100dvh - 328px`) on `.aw-panel.aw-p-atlas.aw-atlas-open`.
   - Added missing `:focus-visible` outlines across all Atlas buttons (including `.aw-panel.aw-p-atlas button` for `Close`).
   - Hardened `@media (forced-colors: active)` with `forced-color-adjust: auto`, matching `:hover:not(:disabled)`, `[aria-pressed="true"]:hover:not(:disabled)`, `:disabled` (`GrayText`, `opacity: 1`), and `color: inherit` on inner text spans (`.aw-atlas-toggle-count`, `.aw-atlas-row-name`, `.aw-atlas-row-meta`, `.aw-atlas-row-action`).
2. **`flag-hub/panel.ts` (`export const FLAG_HUB_CSS`):**
   - Removed `!important` from `@media (prefers-reduced-motion: reduce)`.
   - Completed all 4 Clean View selectors on both `.aw-panel.aw-p-flag-hub` and `dialog.aw-flaghub-dialog`, and added all 6 progressive `#3053`/`#3088` HUD-yield `max-height` tiers (`100dvh - 140px` .. `100dvh - 328px`) on `dialog.aw-flaghub-dialog`.
   - Hardened `@media (forced-colors: active)` with `.aw-flaghub-group`/`.aw-flaghub-query` container parity, matching `:hover:not(:disabled)` and `:disabled` (`GrayText`, `opacity: 1`) across all buttons and workbench links, and `color: inherit` / `HighlightText` on inner preset, chip, and workbench labels so pressed chips stay legible in Windows High Contrast.
3. **`presence/panel.ts` (`PRESENCE_CSS`):**
   - Removed all 4 `!important` rules (Clean View and `@media (prefers-reduced-motion: reduce)`), completed all 4 Clean View selectors on `.aw-panel.aw-p-presence` + `.aw-presence-layer`, and added progressive `#3053`/`#3088` HUD-yield `max-height` tiers + `overflow-y: auto` on `.aw-presence-popover` and `.aw-presence-card`.
   - Hardened `@media (forced-colors: active)` with `.aw-panel.aw-p-presence` surface parity, `:hover:not(:disabled)` / `[aria-pressed="true"]:hover:not(:disabled)` / `:disabled` (`GrayText`), `.aw-ui button.aw-presence-beacon:hover`, `color: inherit` on `.aw-presence-count`, and `.aw-presence-beacon[data-arch="false"] .aw-presence-glint` visibility.
4. **`share/panel.ts` (`SHARE_CSS`):**
   - Removed all 3 `!important` rules in `@media (prefers-reduced-motion: reduce)`, added all 4 Clean View hide selectors, and added progressive `#3053`/`#3088` HUD-yield `max-height` tiers + `overflow-y: auto` on `.aw-p-share .aw-bm-drawer`.
   - Hardened `@media (forced-colors: active)` with `Field`/`FieldText` + `::placeholder { color: GrayText; opacity: 1; }` on `input.aw-link` / `input.aw-bm-note`, specificity-matched `.aw-panel.aw-p-share:has(.aw-bm-drawer:not([hidden])) .aw-share-btn`, and `:hover:not(:disabled)` / `:disabled` (`GrayText`).

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check packages/ui/src/panels/{atlas,flag-hub,presence,share}`: **21 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: **0 errors**
- `@arcward/ui` Node Vitest (`atlas`, `flag-hub`, `presence`, `share`): **6/6 files, 27/27 PASS (`214 ms`)**
- `@arcward/ui` real Chromium (`--project chromium-isolated`): **4/4 files, 20/20 PASS (`1.99 s`)**
