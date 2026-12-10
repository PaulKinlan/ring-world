# 2026-12-10 — Fix `#3037` (`shared-directory` stale `open` state on `stop()`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** Closes `#3037` (`dune-saltation` and `soaring-hud` regressions, plus `shared-directory`'s forced-colors, `close` listener, and `getBoundingClientRect()` backdrop checks are already resolved on `main`; this closes the final remaining item in `apps/web/src/shared-directory/boot.ts`)
- **Branch:** `antigravity/fix-3037-shared-directory-stop`

## Changes
1. **`apps/web/src/shared-directory/boot.ts`:**
   - Reset `open = false` and `pillBtn?.setAttribute('aria-expanded', 'false')` inside `stop()`, dispatching a final closed status event if `wasOpen` so `ctrl.open` is never stuck `true` post-`stop()`.
2. **`apps/web/src/shared-directory/shared-directory.test.ts`:**
   - Pinned `ctrl.open === false` after calling `ctrl.stop()` while open.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS (0 zero-allowlist `pr-quality-guards` issues on `apps/web/src/shared-directory/boot.ts`)
- `biome check apps/web/src/shared-directory`: PASS
- `pnpm --filter @arcward/web typecheck`: PASS
- `@arcward/web` Node Vitest (`src/shared-directory/shared-directory.test.ts`): PASS
