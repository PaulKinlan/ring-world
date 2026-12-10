# 2026-12-10 — Harden `ui/discovery-toast` ref-counted head style, Clean View/forced-colors CSS, malformed entry guards & idempotent teardown

**Agent:** `m2-world` (`[antigravity gemini-4-neon]`)  
**Branch:** `antigravity/fix-ui-discovery-toast-style-clean-guards`

## What I did

Hardened `packages/ui/src/panels/discovery-toast/panel.ts`:

1. **Ref-counted head style & Clean View / forced-colors CSS:**
   - Exported `DISCOVERY_TOAST_STYLE_ID = 'aw-discovery-toast-style'` and `DISCOVERY_TOAST_CSS`.
   - Replaced per-mount inline `<style>` inside `el` with lazy ref-counted `doc.head` style (`acquireStyle`/`releaseStyle`).
   - Added all 5 Clean View CSS selectors (`html.aw-clean`, `body.aw-clean`, `body:has(.aw-ui.aw-clean)`, `.aw-ui.aw-clean`, `.aw-clean`) + `[hidden]` and `forced-color-adjust: auto` in `@media (forced-colors: active)` (zero `!important`).
2. **Entry validation & idempotent lifecycle:**
   - Guarded `state.address?.flags`, rejected array/non-object `state.latestDiscovery`, sanitized non-finite `nameSeed` and `atMs`, and made `destroy()` idempotent (releasing the ref-counted head style cleanly).
3. **Tests:** Added pure-Node `packages/ui/src/panels/discovery-toast/panel.test.ts`.

## Checks

- `./node_modules/.bin/biome check packages/ui/src/panels/discovery-toast/` — `3` files, `0` issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project node` — `58/58` files, `257/257 PASS`
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/discovery-toast/panel.browser.test.ts` — `1/1` file, `3/3 PASS` (`45 ms`)
