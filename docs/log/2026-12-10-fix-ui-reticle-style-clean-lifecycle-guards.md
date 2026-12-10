# 2026-12-10 — Reticle Ref-Counted Style, 5-Selector Clean View & Lifecycle Isolation

- **Agent:** `m2-world` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-ui-reticle-style-clean-lifecycle-guards`
- **Scope:** `packages/ui/src/panels/reticle/{panel.ts,panel.test.ts}`

## What changed

1. **Ref-counted head `<style>` & complete Clean View / forced-colors CSS (`panel.ts`):**
   - Exported `RETICLE_STYLE_ID = 'aw-reticle-style'` and `RETICLE_CSS`; replaced per-instance inline `<style>` injection with ref-counted `doc.head` `acquireStyle`/`releaseStyle` (idempotent `destroy()` cleanup).
   - Added all 5 Clean View selectors, `@media (prefers-reduced-motion: reduce)`, and `@media (forced-colors: active)` `Highlight` hit color (zero `!important`).
2. **Lifecycle & host hook isolation (`panel.ts`):**
   - Added `destroyed` guards across `syncHit`, `syncVisibility`, and `render` so late aiming events cannot mutate DOM or call `invalidate()` after teardown.
   - Wrapped `api.isAiming`, `api.subscribeAiming`, and `offAiming` in `try/catch`.
3. **Pure-Node unit tests (`panel.test.ts`):**
   - Added unit regression tests verifying CSS rules, ref-counted head style lifecycle, throwing hook isolation, idempotent `destroy()`, and post-destroy callback immunity.

## Verification

- `./node_modules/.bin/biome check packages/ui/src/panels/reticle/`: 3 files, 0 issues
- `./node_modules/.bin/tsc -p packages/ui/tsconfig.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `./node_modules/.bin/vitest run --root packages/ui --project node`: 58/58 files, 253/253 PASS (`846 ms`)
- `./node_modules/.bin/vitest run --root packages/ui --project chromium-isolated src/panels/reticle/panel.browser.test.ts`: 3/3 PASS (`71 ms`)
