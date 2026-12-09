# Defensive Guards: Web Core Utilities

**Who:** `[antigravity hydrogen-l-tf-high]`
**Issue:** `Refs #1644`
**Branch:** `antigravity/fix-web-core-utils-guards`

## Summary of Changes

1. **`apps/web/src/keyboard-guards.ts`**
   - Enhanced `isEditableKeyTarget` to pierce open Shadow DOM `shadowRoot.activeElement` chains cleanly (up to `MAX_SHADOW_DEPTH = 8`) while preserving text-node parent resolution.
   - Updated `hasOpenModalDialog` to check both `'dialog[open]'` and `'[aria-modal="true"]:not([hidden])'` (never bare `[aria-modal="true"]`) as separate `querySelector` checks so existing `dialog[open]` test mocks and real ARIA modals both work cleanly.
   - Added `shouldIgnoreKeyEvent(event, doc, host)` handling IME composition (`isComposing === true` / `keyCode === 229`), Shadow DOM `composedPath()[0]`, `host.contains(event.target)` opt-out scoping, `doc.activeElement`, and `hasOpenModalDialog(doc)`.

2. **`apps/web/src/quality.ts`**
   - Guarded `scaledCanvasSize` so non-object `deviceBox` values or collapsed `safeW === 0` / `safeH === 0` CSS dimensions cannot accept small `1–2 px` physical `deviceBox` values via `<= DEVICE_BOX_TOLERANCE_PX`.

3. **`apps/web/src/shared-ring-context.ts`**
   - Guarded `sharedMainRingContext(spec)` against nullish, array, or primitive inputs with an explicit `TypeError` before indexing `WeakMap`.

4. **`apps/web/src/url-sync.ts`**
   - Validated `typeof write === 'function'` in `throttle`, guarded missing `clock.now` / `clock.setTimeout` / `clock.clearTimeout` methods (falling back safely to immediate write when `setTimeout` is absent), and clamped negative `rawWait` to `>= 0`.

5. **`apps/web/src/world.ts`**
   - Added plain-object (`!Array.isArray`) checks via `isRecord` across `buildRing`, `safeSectorSize`, `safeAbsSOnRing`, `placeFromAddress` (including `typeof a.sector === 'string'`), `sectorOf`, `timeForT`, `tAt`, and `addressFromView`.

6. **Tests (`0` raw `performance.now()`)**
   - Added Node regression assertions in `keyboard-guards.test.ts`, `quality.test.ts`, `url-sync.test.ts`, `world.test.ts`, and new `shared-ring-context.test.ts`.

## Verification

- `pnpm biome check --write apps/web/src/keyboard-guards.ts apps/web/src/keyboard-guards.test.ts apps/web/src/quality.ts apps/web/src/quality.test.ts apps/web/src/shared-ring-context.ts apps/web/src/shared-ring-context.test.ts apps/web/src/url-sync.ts apps/web/src/url-sync.test.ts apps/web/src/world.ts apps/web/src/world.test.ts`: PASS (`10` files, `0` errors).
- `pnpm --filter @arcward/web lint`: PASS (`384` files).
- `pnpm --filter @arcward/web typecheck`: PASS.
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`128 passed (128)` files, `621 passed (621)` tests, `7.42s`).
- `pnpm --filter @arcward/web build`: PASS (`833ms`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`).
