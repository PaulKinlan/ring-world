# 2026-12-10 — Harden `ui/thermals` 5-selector Clean View, forced-colors meter CSS & direct `formatAloftSubline` own-property guards

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-thermals-clean-forced-colors-subline-guards`

## What I did

Hardened `packages/ui/src/panels/thermals/{types.ts,panel.ts}`:

1. **`types.ts`:**
   - Guarded `formatAloftSubline` with `!Array.isArray`, `Object.hasOwn` (`own()`), and `optionalClamped` across `airDensity`, `effectiveG`, `gliding`, `airspeedMps`, and `climbMps` so direct calls with prototype-inherited, array, non-finite, or `1e300` values never emit `NaN`, `Infinity`, or scientific notation.
2. **`panel.ts`:**
   - Exported `THERMALS_CSS` (preserving inline `<style>` expected by `thermals.browser.test.ts:138`).
   - Completed all 5 Clean View CSS selectors (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`, `.aw-clean`) + `.aw-panel.aw-p-thermals[hidden]`, and added `forced-color-adjust: auto` / `forced-color-adjust: none` meter rules in `@media (forced-colors: active)` (zero `!important`).
   - Guarded `detail.liftMps` finiteness before `aria-valuenow` formatting.
3. **Tests:** Extended `packages/ui/src/panels/thermals/thermals.test.ts`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/thermals/` — **5 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — **0 errors**
- `node tools/check/src/cli.ts` — **17/17 PASS**
- `./node_modules/.bin/vitest run --root packages/ui --project node` — **57/57 files, 260/260 PASS (`781 ms`)**
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/thermals/thermals.browser.test.ts` — **1/1 file, 4/4 PASS (`257 ms`, variometer update `0.0031 ms/update` vs `0.15 ms` budget)**
