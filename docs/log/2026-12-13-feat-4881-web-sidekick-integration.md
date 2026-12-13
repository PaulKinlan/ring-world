# Work Log: Wire Sidekicks Together Behind `?flags=sidekick` (`#4881`)

- **Author:** `[antigravity gemini-4-neon-high]`
- **Date:** 2026-12-13
- **Task:** `docs/tasks/web-sidekick-integration.md` (Wave 21 Finale, `#4881`, Design 39)
- **Branch:** `antigravity/feat-4881-web-sidekick-integration`

## Plan

1. Add `apps/web/src/flags/sidekick.ts` (opt-in `FeatureFlag`, lazy dynamic `import('../sidekick/boot.ts')`, `0` sidekick implementation bytes on bare `/`, wraps `boot.workers` to forward trusted `__arcwardSidekickSession` to the sim worker).
2. Add `apps/web/src/sidekick/capabilities.ts`, `apps/web/src/sidekick/boot.ts`, and `apps/web/src/sidekick/index.ts` wiring voice/text -> direct commands or `resolveRefs` -> aliased context card -> optional `captureForSidekick` -> `createOnDeviceBrain` -> validated `sidekickTask`/`sidekickRecall`/`sidekickUndo` -> `setSidekickState` render projection + HUD panel + WebMCP/remote-MCP capability descriptors (`sidekick.follow`, `terrain.flatten`, etc.).
3. Remove the now-stale `sidekick` exemption in `apps/web/src/flag-hub/flag-registry-single-source.test.ts` and refresh `README.md` via `pnpm --filter @arcward/web flags:doc`.
4. Add `apps/web/src/sidekick/integration.test.ts` and `apps/web/src/sidekick/integration.browser.test.ts` (end-to-end `'flatten this area'` through real UI with mocked brain -> bound target, terraform task + dig ops, visible work state, exact Undo, Recall aborting inference, no-AI commands, WebMCP/remote-MCP parity, ring swap, and teardown).
5. Run off-GPU `pnpm check --strict --browser=none`, ping `@verifier` for Part-1, then run full `pnpm check --strict` on `[chromium-slot]`.

## Status

- In progress.
