# 2026-12-09 — Fix #2087: Harden `quality.ts`, `keyboard-guards.ts`, and `workers/render-bridges.ts`

**Agent:** antigravity previous model (`@water-border`)  
**Issue:** #2087  
**Branch:** `antigravity/fix-2087-web-core-utils-guards`

## Summary of changes

1. **`apps/web/src/quality.ts`**
   - Guarded `parseQualityParam()` against non-string `search` inputs (`typeof search !== 'string' || search.length === 0`).
   - Added runtime `isQuality()` validation (`'low' | 'high'`) across `resolveQuality()`, `startQuality()`, `backingCanvasSize()`, and `nextQualityUrlParam()` so invalid runtime overrides fall through cleanly instead of propagating invalid quality strings.
   - Guarded `startQuality()` against nullish `env` (`env?.coarsePointer === true`).
   - Guarded `scaledCanvasSize()` against `deviceBox.inlineSize / raw` or `deviceBox.blockSize / raw` overflowing to `Infinity` on subnormal positive `rawDpr`.
2. **`apps/web/src/keyboard-guards.ts`**
   - Fixed `hasOpenModalDialog()` so stub `Document.querySelector` returning `undefined` returns `false` (`!= null` instead of `!== null`) and isolated throwing `querySelector()` calls.
   - Updated `isEditableKeyTarget()` to inspect `parentElement` for text nodes (`nodeType === 3`), trim whitespace around `<input type>`, and support synthetic `contentEditable` attribute strings (`'true' | '' | 'plaintext-only'`) when `isContentEditable` is absent.
3. **`apps/web/src/workers/render-bridges.ts`**
   - Guarded `collectRenderWorkerBridgeAttachers()` against nullish `modules` and restricted `attachRenderBridge` lookup to own properties via `Object.hasOwn()`.
   - Guarded `composeRenderWorkerBridges()` against nullish `baseHooks` and isolated throwing or nullish-returning `attach()` adapters so one failing opt-in bridge cannot crash render worker startup or drop previously composed hooks.
4. **Tests**
   - Added regression tests in `apps/web/src/quality.test.ts`, `apps/web/src/keyboard-guards.test.ts` (new), and `apps/web/src/workers/render-bridges.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web typecheck`: PASS
- `pnpm --filter @arcward/web exec biome check src/quality.ts src/quality.test.ts src/keyboard-guards.ts src/keyboard-guards.test.ts src/workers/render-bridges.ts src/workers/render-bridges.test.ts`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/quality.test.ts src/keyboard-guards.test.ts src/workers/render-bridges.test.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
