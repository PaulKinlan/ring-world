# 2026-12-10 — Harden `ui/craft` own-property telemetry formatting, 5-selector Clean View, forced-colors `:disabled` & hook isolation

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-craft-proto-clean-hook-guards`

## What I did

Hardened `packages/ui/src/panels/craft/{format.ts,panel.ts}`:

1. **`format.ts`:**
   - Added `ownNum` / `ownBool` helpers (`!Array.isArray` + `Object.hasOwn`) across `formatCraftSpeed`, `formatCraftAltitude`, and `formatCraftGravity` so prototype-inherited fields and array payloads fall back safely.
2. **`panel.ts`:**
   - Completed all 5 Clean View CSS selectors (`.aw-clean .aw-panel.aw-p-craft`) + `.aw-panel.aw-p-craft[hidden]` and added `.aw-p-craft button:disabled` (`GrayText`) under `@media (forced-colors: active)` (zero `!important`, preserving inline `<style>` expected by `panel.browser.test.ts:270`).
   - Isolated `api.setCraftTier` and `api.setCraftReducedMotion` clicks in `try/catch` (skipping optimistic state mutations and toasts on throw).
   - Guarded `state.craft` against array payloads and prototype-only `tier`/`reducedMotion` properties.
3. **Tests:** Extended `packages/ui/src/panels/craft/format.test.ts`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/craft/` — `4` files, `0` issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `57/57` files, `258/258 PASS` (`773 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/craft/panel.browser.test.ts` — `1/1` file, `7/7 PASS` (`211 ms`, `0.010 ms` vs `0.200 ms` budget)
