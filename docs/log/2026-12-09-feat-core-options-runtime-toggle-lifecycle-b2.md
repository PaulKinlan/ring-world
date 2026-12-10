# Core Runtime Toggle Lifecycle Hardening Batch 2 (`antigravity/feat-core-options-runtime-toggle-lifecycle-b2`)

- **Agent:** Antigravity (`render-trees`)
- **Base:** `origin/main` (rebased onto latest `origin/main` before push)
- **Scope:** Multi-cycle `boot -> stop -> boot -> stop` lifecycle hardening across five `apps/web` runtime-toggleable controllers (`building`, `digging`, `caves-lighting`, `expedition-journal`, `fast-travel`) and deterministic teardown/re-mount unit tests.

## Changes

- `apps/web/src/building/boot.ts` & `apps/web/src/building/boot.test.ts`
  - Reset `panelOpen = false` inside `stop()` so `ctrl.panelOpen` resets cleanly on teardown and stays clean when `setPanelOpen(true)` is called after `stop()`.
  - Added multi-cycle `boot -> stop -> boot -> stop` assertions verifying document/window event listener counts (`BUILDING_READY_EVENT`, `BUILDING_ACTION_EVENT`, `keydown`), hint-strip removal, audio cleanup, and `panelOpen` reset.
- `apps/web/src/digging/boot.ts` & `apps/web/src/digging/boot.test.ts`
  - Guarded `setTool()` when `stopped` is true so post-stop tool calls do not mutate world digging state or dirty persistence.
  - Updated `stop()` to dispose an owned clean store synchronously (`store.dispose()`) rather than waiting on a promise microtask, detaching `window` `'pagehide'` listeners immediately before synchronous re-mount while preserving async flush-then-dispose when dirty writes remain.
  - Added multi-cycle `boot -> stop -> boot -> stop` tests covering post-stop `setTool` noop, synchronous `'pagehide'` detachment, and clean re-mount.
- `apps/web/src/caves-lighting/boot.ts` & `apps/web/src/caves-lighting/boot.test.ts`
  - Guarded `clearPointLights()` with `if (stopped || placedLights.length === 0) return;` so post-stop clears cannot re-push or leak bridge dispatches.
  - Added multi-cycle `boot -> stop -> boot -> stop` tests covering listener detachment (`CAVES_HUD_READY_EVENT`, `CAVES_HUD_ACTION_EVENT`, `keydown`, `motionQuery`), timer teardown, and post-stop method guards.
- `apps/web/src/expedition-journal/boot.ts` & `apps/web/src/expedition-journal/expedition-journal.test.ts`
  - Blurred `doc.activeElement` when focused inside `dom.host` before removing the host element in `stop()`, preventing stale focus traps across runtime toggles.
  - Added multi-cycle `boot -> stop -> boot -> stop` tests verifying focus blur on teardown, listener detachment, and repeated re-mount cleanup.
- `apps/web/src/fast-travel/boot.ts` & `apps/web/src/fast-travel/fast-travel.test.ts`
  - Reset `open = false`, synced `pillBtn` `aria-expanded="false"`, and blurred `doc.activeElement` when contained inside `dialogEl` or `hostEl` during `stop()`.
  - Added multi-cycle `boot -> stop -> boot -> stop` tests verifying dialog state reset, focus blur, listener detachment, and re-mount safety.

## Verification

- `biome check` across all 10 modified TypeScript files: clean (`0` fixes).
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: exit `0`.
- `vitest run --project node --repeats 25` across the 5 modified test suites (`src/building/boot.test.ts`, `src/digging/boot.test.ts`, `src/caves-lighting/boot.test.ts`, `src/expedition-journal/expedition-journal.test.ts`, `src/fast-travel/fast-travel.test.ts`): `5/5` files, `47/47` tests x25 repeats passed.
- Full `@arcward/web` node suite, `tools/check`, `@arcward/tool-check`, and `@arcward/web` production Vite build verified after final rebase onto `origin/main` (recorded in PR / swarm handoff).
