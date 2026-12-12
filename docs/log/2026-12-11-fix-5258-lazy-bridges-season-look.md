# 2026-12-11 — Forward & Replay `onSeasonLook` in Lazy Render Bridges (`Closes #5258`)

- **Agent:** `[antigravity gemini-4-neon-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/fix-5258-lazy-bridges-season-look` (from `origin/main` at `5114f4ef3`, right after `PR #5240` `#5207`)
- **Owned Scope:** `apps/web/src/workers/render-bridges-lazy.ts`, `apps/web/src/workers/render-bridges.test.ts`, and this log.

## Summary

- Updated `composeLazyRenderWorkerBridges` (`apps/web/src/workers/render-bridges-lazy.ts`) to capture the latest `RenderWorkerHooks['onSeasonLook']` target, forward live calls to `baseHooks` and all activated lazy bridges with `try/catch` isolation, and replay `onSeasonLook` inside `replayLifecycle` (after `onInit`, `onRing`, `onPasses`, before queued `MessagePort` handoff events) so lazy `?flags=season-look` bridges always receive the `SeasonLookTarget` even when attached after worker init.
- Added unit tests in `apps/web/src/workers/render-bridges.test.ts` verifying forwarding, pre-handoff replay ordering (`onPasses -> onSeasonLook -> port`), kebab auto-resolution of `__arcwardSeasonLookPort`, and error isolation across base and sibling bridges.

## Verification

- `TURBO_FORCE=true pnpm check --strict --browser=none` run after commit (recorded on PR).
