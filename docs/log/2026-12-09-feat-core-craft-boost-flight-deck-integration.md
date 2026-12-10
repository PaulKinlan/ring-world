# Craft Companion Suite Integration (`flight-deck`, `craft-slipstream`, `craft-boost-gates`)

- **Tool & model:** `antigravity` (`player-controller`)
- **Date:** 2026-12-09
- **Refs:** `#331`, `#2277`, `#2329`

## Summary

Integrated Flight Deck cockpit telemetry (`flight-deck`), slipstream visual cue (`craft-slipstream`), and nearby procedural boost-gate speed trials (`craft-boost-gates`) so they activate seamlessly whenever the player enters craft or flight mode and stay dormant with zero eager DOM/dynamic-import/rAF work on foot.

## What Was Built

- **Shared companion lifecycle (`apps/web/src/craft/companion-suite.ts`)**
  - `createCraftCompanionSuite(app, opts)` coordinates lazy attachment, pause/resume, and cleanup of `flight-deck`, `craft-slipstream`, and `craft-boost-gates` when craft or `fly` mode is active.
  - On foot (`walk`), companion dynamic imports, rAF loops, and DOM hosts stay dormant (zero eager on-foot overhead).
  - Supports `?flags=no-flight-deck`, `?flags=no-craft-slipstream`, and `?flags=no-craft-boost-gates` (as well as `-<flag>`) opt-outs and deduplicates mounts via `claimCompanionMount` / `releaseCompanionMount` when individual flags are also enabled explicitly.
  - Persists user toggle preference in `localStorage['arcward:craft-companions:v1']` and broadcasts `'arcward:craft-companions-toggle'`.
  - `standbyFlagUntilCraftOrFlight(...)` gates the standalone `flight-deck`, `craft-slipstream`, and `craft-boost-gates` flag entrypoints (`apps/web/src/flags/*.ts`) so they also respect craft/flight standby and reuse any transferred render `MessagePort`s (`registerCompanionRenderPort` / `consumeCompanionRenderPort`).
- **Craft bridge wiring (`apps/web/src/craft/bridge.ts`)**
  - Mounted `createCraftCompanionSuite(app, { initialCraft })` inside `registerCraftBridge(app, handler)` and exposed `setCompanionsEnabled` / `isCompanionsEnabled` on `CraftBridgeHandler` and `craftUiApi(app)` (kept `apps/web/src/craft/controller.ts`, `apps/web/src/flags/craft.ts`, `apps/web/src/skeleton/flags.ts`, and `apps/web/src/skeleton/wire.ts` untouched to avoid multi-PR conflicts).
- **Standby & toggle controls in companion modules**
  - `apps/web/src/craft-boost-gates/boot.ts`: added `initialActive?: boolean`, `readonly active: boolean`, and `setActive(active)` so inactive state hides the toast, skips eager course generation, stops rAF, and clears render gates until activated.
  - `apps/web/src/craft-slipstream/boot.ts`: added `initialVisible?: boolean`, synced `host.hidden`, and paused/resumed rAF cleanly via `stopRaf()` / `startRaf()`.
  - `apps/web/src/flight-deck/ui.ts` & `apps/web/src/flight-deck/boot.ts`: added `onToggleCompanions`, `initialCompanionsEnabled`, and `setCompanionsEnabled(enabled)` to render a one-click `Trials & Wake: ON|OFF` (`data-action="toggle-companions"`) toggle in `.aw-fd-header`.
- **Tests (`apps/web/src/craft/companion-suite.test.ts`)**
  - Added 3 unit tests covering zero eager on-foot cost, craft/`fly` activation + on-foot pause, one-click toggle + `localStorage` persistence, `?flags=no-...` opt-outs, standalone flag deduplication via `standbyFlagUntilCraftOrFlight`, `registerCraftBridge`/`craftUiApi`/`arcward:craft-toggle` integration, and standby boot options on `attachCraftBoostGates` / `attachCraftSlipstream`.

## Checks & Measurements

- Open PR overlap check (`31` open PRs): `0` overlapping files (`git merge-tree --write-tree origin/main HEAD` `MT_RC=0`).
- `pnpm exec biome check --vcs-enabled=false` on all 10 touched `.ts` files: passed (`0` fixes needed).
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit`: passed.
- Targeted Vitest node run (`--repeats 10`, 5 files): `5/5` test files, `19/19` tests passed (`craft/companion-suite.test.ts`, `craft/craft.test.ts`, `craft-boost-gates/boot.test.ts`, `craft-slipstream/slipstream.test.ts`, `flight-deck/flight-deck.test.ts`).
- Full `@arcward/web` `src/` Vitest node run: `210/210` test files, `1143/1143` tests passed (full node run including `dev/`: `213 passed | 1 failed (214)`, `1156 passed | 4 skipped (1160)` — only `dev/serve.test.ts` fails pre-existing on `origin/main` in this worktree due to missing `@arcward/ringspec` resolution from `apps/collector/src/mcp/catalog.ts`).
- Repo checks (`node --experimental-strip-types tools/check/src/cli.ts`): `17/17` passed.
- `pnpm --filter @arcward/tool-check test`: `10/10` test files, `68/68` tests passed.
- `pnpm --filter @arcward/web run build`: succeeded (`1.50s`).
