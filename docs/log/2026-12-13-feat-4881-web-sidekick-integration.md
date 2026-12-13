# Work Log: Wire Sidekicks Together Behind `?flags=sidekick` (`#4881`)

- **Author:** `[antigravity gemini-4-neon-high]`
- **Date:** 2026-12-13
- **Task:** `docs/tasks/web-sidekick-integration.md` (Wave 21 Finale, `#4881`, Design 39)
- **Branch:** `antigravity/feat-4881-web-sidekick-integration`
- **Pull Request:** `#5816` (`Closes #4881`)

## Summary of Changes

1. **Lazy opt-in feature flag (`apps/web/src/flags/sidekick.ts`)**:
   - Registers `sidekick` (`stage: 'experimental'`, `ownerIssue: 4881`, `hub` entry under `AI Sidekick`) without enabling it by default on bare `/`.
   - Wraps `boot.workers` inside `configure()` so the raw `sim` `Worker` reference is captured for posting the trusted `__arcwardSidekickSession` sideband message (`#5761`/`#5802`).
   - Loads `../sidekick/boot.ts` strictly via dynamic `import()` inside `apply(app)` with an early-stop guard, adding `0` sidekick implementation bytes to bare `/`.
2. **SK6 capability catalog & WebMCP parity (`apps/web/src/sidekick/capabilities.ts`)**:
   - Defines `SIDEKICK_CAPABILITIES` (`sidekick.follow`, `sidekick.go_to`, `sidekick.wait`, `sidekick.return`, `sidekick.recall`, `sidekick.undo`, `sidekick.survey`, `terrain.dig`, `terrain.fill`, `terrain.flatten`, `terrain.smooth`, `terrain.dig_down`) using `@arcward/capabilities` (`toWebMcpTools`, `toRemoteMcpTools`, `toPromptApiTools`).
   - Projects sim `SidekickState` into `SidekickRenderState` without leaking `ownerId` to the render worker.
   - Registers WebMCP tools when `?flags=webmcp` is opted in and cleanly unregisters on teardown.
3. **Play-rail UI mount (`apps/web/src/sidekick/ui-mount.ts`)**:
   - Mounts the right-hand play rail (`z-index: var(--aw-z-hud-pill, 15)`), `>= 44 px` `Sidekick` opener button, `mountSidekickPanel` HUD dialog, text command `<form>`, `createPushToTalk` voice caption/PTT control, and `mountSidekickCommands` direct no-AI command handler (falling back to headless `createSidekickCommands` in Node).
4. **Main-thread integration controller (`apps/web/src/sidekick/boot.ts`, `apps/web/src/sidekick/index.ts`)**:
   - Fails closed when `?flags=sidekick` is absent or on `/w/` shared worlds without an authenticated `ownerId`.
   - Posts `__arcwardSidekickSession` + `sidekickSpawn` on boot and on ring changes; revokes session (`ownerId: null`), clears render drone (`setSidekickState: null`), aborts in-flight inference, unregisters WebMCP tools, and removes DOM on `stop()`.
   - Routes submitted text/voice commands through direct no-AI grammar first; otherwise resolves refs (`resolveRefs`), optionally captures the frame (`captureForSidekick`), builds an aliased context card (`createContextCardBuilder` with `@arcward/capabilities` `createToolSearch`), runs `brain.plan`, validates tool arguments with `validateArgs`, and emits owner-issued `sidekickTask` / `sidekickRecall` / `sidekickUndo` messages.
5. **Flag registry & docs (`apps/web/src/flag-hub/flag-registry-single-source.test.ts`, `README.md`)**:
   - Removed the temporary `sidekick:` exemption in `flag-registry-single-source.test.ts` now that `apps/web/src/flags/sidekick.ts` is registered.
   - Regenerated `README.md` via `pnpm --filter @arcward/web flags:doc`.
6. **End-to-end integration tests (`apps/web/src/sidekick/integration.test.ts`, `apps/web/src/sidekick/integration.browser.test.ts`)**:
   - Verifies opt-in flag registration, flag-off & `/w/` fail-closed guards, end-to-end `"flatten this area"` -> mocked brain -> aliased card -> `terraform` task -> real `@arcward/sim` `applyDigOp` -> `setSidekickState` (`work: 'dig'`, no `ownerId`) -> HUD `Undo:` + `rollbackWorldDigByTask` back to `0` edited chunks, direct no-AI commands, `Recall` aborting in-flight inference, ring swap respawn, SK6 WebMCP / remote-MCP descriptor parity, and clean teardown.

## Follow-up Filed

- `#5820` (`found`, `size-S`, unassigned): wire `packages/sim/src/sidekick-terraform/` (`#4876`) and `sidekickUndo` into `packages/sim/src/sidekick/entity.ts` and `packages/sim/src/worker.ts`.

## Verification

- Off-GPU Part-1 (`env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`): pending commit run.
- Full strict Chromium check (`pnpm check --strict`): pending `[chromium-slot]` turn after Part-1 audit.
