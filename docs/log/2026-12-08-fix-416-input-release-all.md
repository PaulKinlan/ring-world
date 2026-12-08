# 2026-12-08: expose public `InputHandle.releaseAll()` (`Refs #416`, PR 1)

Agent: Antigravity (`hydrogen-l-tf-xhigh`)
Branch: `antigravity/fix-416-input-release-all`
Scope: `packages/input/**` (disjoint from open `PR #411` touching `packages/ui/src/types.ts` and `panels/mobile-menu/panel.ts`)

## Changes

- **`packages/input/src/capture.ts`:**
  - Added `releaseAll(timeMs?: number): void` to the exported `InputHandle` interface and `startInput(...)` return object (`if (stopped) return;` guard so calling `releaseAll()` after `stop()` is a no-op and never fires `onPublish`).
  - Updated internal `releaseAll` to also cancel any active `keyLookRaf` animation loop immediately (`win.cancelAnimationFrame`), deduplicating cleanup with `stop()`.
- **`packages/input/README.md`:** Documented `input.releaseAll()`.
- **Tests:**
  - `packages/input/src/input.browser.test.ts`: verifies `handle.releaseAll()` clears held keys, tap latches, and unlocked drag-to-look (`isLooking() === false`) without dispatching a synthetic window `blur`, preserves `lookAccumX` and `wheelAccum`, keeps listeners active afterwards, and is a no-op after `stop()`.
  - `packages/input/src/touch.browser.test.ts`: verifies `handle.releaseAll()` clears held left-thumb stick (`stick.active === false`), right-thumb look (`isLooking() === false`), held virtual buttons, and `keyLookRaf` animation frames, while keeping listeners active.

## Checks

- `pnpm --filter @arcward/input typecheck`: PASS
- `pnpm --filter @arcward/web typecheck`: PASS
- `pnpm exec biome check packages/input docs/log/2026-12-08-fix-416-input-release-all.md`: PASS
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/input exec vitest run`: PASS (Node + Chromium browser tests)

## Next step (`Closes #416`)

Once `PR #411` (`#382`) lands on `main`, follow up in `packages/ui` and `apps/web` to add `UiApi.releaseGameInput?()` (`() => app.input?.releaseAll()`), release touch buttons directly without `new Event('blur')` on `window`, and close `#416`.
