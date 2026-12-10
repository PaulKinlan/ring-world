# 2026-12-10 — Harden `ui/mobile-layout` Clean View selectors, forced-colors CSS, throwing viewport probes & box/type guards

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-mobile-layout-clean-forced-colors-guards`

## What I did

Hardened `packages/ui/src/mobile-layout.ts`:

1. **Geometry & viewport probe guards:**
   - Guarded `isFiniteBox` against arrays and throwing getters while remaining 100% compatible with WebIDL `DOMRect` prototype getters (no `Object.hasOwn` on `DOMRect`).
   - Wrapped `win.innerWidth` / `win.innerHeight` reads in `isPortrait` and `phoneLayoutApplies` with `try/catch`.
   - Enforced `typeof panelId === 'string'` in `classifyPhonePanel` (non-string runtime inputs fall back to `'stay'`).
2. **External Clean View & complete WCAG `forced-colors` CSS:**
   - Extended `PHONE_CSS` Clean View selectors for `.aw-phone-top` and `.aw-phone-bottom` to honor external `html.aw-clean`, `body.aw-clean`, and `.aw-clean` roots alongside `.aw-ui.aw-phone.aw-clean`.
   - Completed `@media (forced-colors: active)` rules with `forced-color-adjust: auto`, `Canvas`/`CanvasText`, `ButtonFace`/`ButtonText`, `:disabled` `GrayText`, and `Highlight` focus outlines (zero `!important`).
3. **Tests:** Extended `packages/ui/src/mobile-layout.test.ts`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/mobile-layout.ts packages/ui/src/mobile-layout.test.ts` — `2` files, `0` issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `57/57` files, `260/260 PASS` (`917 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/mobile-layout.browser.test.ts` — `1/1` file, `22/22 PASS` (`682 ms`, `phone ui.update = 0.008 ms`)
