# 2026-12-09 — Controls Guide v3 (`?flags=controls-guide`): Complete Wave 600 Hotkey Reference, Input-Device Filter & 1-Click Markdown Cheat Sheet

**Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
**Branch:** `antigravity/feat-controls-guide-v3`

## What Changed

Upgraded **Controls Guide (`?flags=controls-guide`)** to **v3**, strictly inside `apps/web/src/controls-guide/**` (zero edits to `apps/web/src/flags/controls-guide.ts`, `packages/core`, `packages/ui`, other HUD modules, or `pnpm-lock.yaml`; cold-boot-diet safe; zero new HUD pills; exact `#2658` `?` trigger placement `top: max(14px, env(safe-area-inset-top, 0px)); left: calc(50% + 132px);` preserved byte-for-byte):

1. **Complete Wave 600 Shortcut & Flight Reference (`apps/web/src/controls-guide/bindings.ts`):**
   - Added active Wave 600 shortcuts and O'Neill zero-G axis flight controls across the 4 categorized sections: `Alt+Shift+=` (Flight Autopilot & Heading Lock), `O'Neill Zero-G Axis Flight` (`0.72 R`, capped at `0.85 R`), `Alt+Shift+X` (Shared World Edits), `Alt+Shift+G` (Agent Explorer v3 personas), plus updated notes for World Lab (`13+ Generators`), Living Explore (`30 spectacles`), Fast Travel v2, Expedition Journal v2, Photo Studio v3, MCP Connect v3, and Shared Worlds Directory v2.
   - Tagged every binding row with additive `devices?: readonly ('keyboard' | 'mouse' | 'gamepad')[]`.
2. **Input-Device Filter Pills (`All | Keyboard | Mouse & Trackpad | Gamepad`) (`bindings.ts`, `boot.ts`):**
   - Added `CONTROLS_DEVICE_FILTERS`, device filtering inside `filterControlGroups(groups, query, deviceFilter)` (100% backwards-compatible with 2-arg callers), `role="group"` `aria-pressed` filter pills (`button.aw-cg-device-filter[data-device-filter="<id>"]`) paired cleanly with the existing search box and `aria-live="polite"` result count.
3. **1-Click "Copy Cheat Sheet" (`bindings.ts`, `boot.ts`):**
   - Added `formatControlsMarkdownCheatSheet()` and controller `getCheatSheetMarkdown()` / `copyCheatSheet()` + `button[data-action="copy-cheat-sheet"]` (`#f8fafc` on `#075985` = `7.24:1` WCAG AAA) with Clipboard API + `execCommand('copy')` fallback + `copyText` test seam, polite `aria-live="polite"` status (`[data-cg-copy-status]`), reset timer cleared cleanly in `stop()`, `@media (prefers-reduced-motion: reduce)`, `@media (forced-colors: active)`, `#5106`-clean CSS, zero `innerHTML`, capture-phase `Escape`, and full idempotent `stop()`.
4. **Tests:**
   - Expanded `apps/web/src/controls-guide/controls-guide.test.ts` (9/9 tests) and `apps/web/src/controls-guide/controls-guide.browser.test.ts` (WCAG AA contrast on device filter & Copy Cheat Sheet buttons, all Wave 600 hotkeys, Markdown export, Clean View, Escape, and `stop()`).

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `test-hygiene`)**
- `pnpm exec biome check apps/web/src/controls-guide/`: **PASS (`4` files, `0` issues)**
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): **PASS (`0` errors)**
- `@arcward/web` Node Vitest (`controls-guide.test.ts`, `flags.test.ts`, `bundle-diet.test.ts`, `flag-hub/catalog.test.ts`): **4/4 files, 21/21 PASS (`1.31 s`)**
- `pnpm --filter @arcward/web build`: **PASS**
- Real Chromium `controls-guide.browser.test.ts` runs in CI / verifier Chromium.
