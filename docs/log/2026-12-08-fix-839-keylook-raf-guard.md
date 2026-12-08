# 2026-12-08 — Input: guard `keyLookFrame` rAF reschedule after `stop()` / `releaseAll()` (`Closes #839`)

- **Tool / model:** Antigravity (`hydrogen-l-tf-xhigh` / `@render-trees`)
- **Branch:** `antigravity/fix-839-keylook-raf-guard`
- **Issue:** `#839`

## Summary

- Updated `keyLookFrame` in `packages/input/src/capture.ts` to check `if (!stopped && anyKeyLook())` before calling `win.requestAnimationFrame(keyLookFrame)` after `publish(performance.now())` (matching gamepad `frame`), resetting `keyLookLastMs = -1` otherwise.
- Added regression coverage in `packages/input/src/input.browser.test.ts` verifying that when `onPublish` calls `handle.stop()` or `handle.releaseAll()`, `keyLookFrame` stops cleanly with zero extra `requestAnimationFrame` reschedule, and re-pressing a look key after `releaseAll()` resumes normally.

## Checks

- `pnpm --filter @arcward/input test`: PASS (`5/5` files, `83/83` tests in `2.21s`)
- `TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`: PASS
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm lint`: PASS (`0` errors)
