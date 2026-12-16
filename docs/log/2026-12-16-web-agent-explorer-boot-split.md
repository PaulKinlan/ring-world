# Session Log: Modularize `apps/web/src/agent-explorer/boot.ts`

- **Date:** 2026-12-16
- **Issue:** Closes `#7002` (Refs `#5374`)
- **Author:** `[antigravity worker]`
- **Branch:** `antigravity/web-agent-explorer-boot-split-7002` (off `origin/main@3b305a8ef`, merged `origin/main@c72846fe9`)

## Summary of Changes

Split `apps/web/src/agent-explorer/boot.ts` (`1,661` LOC) into cohesive, strictly acyclic `<= 600` LOC modules under `apps/web/src/agent-explorer/boot/` and removed `"apps/web/src/agent-explorer/boot.ts": 1661` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,661` cap LOC):

- `apps/web/src/agent-explorer/boot/types.ts` (`102` LOC): event constants (`EXPLORER_AVATARS_EVENT`, `AGENT_EXPLORER_STATUS_EVENT`, `AGENT_EXPLORER_TICK_MS`, `MAX_AGENT_TICK_MS`), `GOALS`, `MANUAL_MOVE_CODES`, `AgentExplorerController`, `AttachAgentExplorerOptions`, `ExplorerHudRefs`.
- `apps/web/src/agent-explorer/boot/guards.ts` (`142` LOC): `isSharedWorldPath`, `shouldToggleAgentExplorerKey`, clean-view/modal/editable input guards, `prefersReducedMotion`, `safeRingKey`, `readPlayerPos`, `safeCall`, `createButton`.
- `apps/web/src/agent-explorer/boot/hud.ts` (`478` LOC): co-located `AGENT_EXPLORER_CSS` (with Clean View `html.aw-clean` / `body.aw-clean` / `.aw-clean` suppression co-located with DOM mounting per `clean-view-coverage.test.ts`), ref-counted style attach/release, `mountAgentExplorerRoot`, and `writeClipboardText`.
- `apps/web/src/agent-explorer/boot/drawer.ts` (`507` LOC): `createEmptyHudRefs`, `buildExplorerDrawer`, and `renderExplorerHud`.
- `apps/web/src/agent-explorer/boot/input.ts` (`233` LOC): `computeRideAlongTeleport` (preserving `clampAirborneCylinderAltitude`), capture-phase `Escape`/movement/hotkey listener, pointer drag yield, and deduped `doc`/`win` M3/M4/M5 signal listeners.
- `apps/web/src/agent-explorer/boot.ts` (`468` LOC): barrel preserving 100% of value/type exports and implementing `attachAgentExplorer`.
- `apps/web/src/agent-explorer/boot-barrel.test.ts` (`59` LOC): export parity, strict `<= 600` LOC checks, and DFS acyclic import DAG verification across `boot.ts` and `boot/*.ts`.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node src/agent-explorer/ src/flags/clean-view-coverage.test.ts`: `3/3` test files, `15/15` tests passed (`5.39s`).
- `pnpm --filter @arcward/web typecheck` and `node tools/check/src/cli.ts`: passed (`24/24` repo checks).
- Stage-1 off-GPU `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`: passed on `224f7e27f` in `9 s` (after `a4d716efa` in `47 s`; `repo checks: passed in 5.9 s`; `@arcward/web:test:node`: `491` files / `2,957` tests passed; `Tasks: 7 successful, 7 total`; `bundle-budget: passed`).
- Stage-2 Chromium + full `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict`: passed on merged head `da46baca9` in `64 s` (`repo checks: passed in 5.1 s`; `@arcward/tool-check:test:node`: `33/33` files / `241/241` tests; `@arcward/web:test:node`: `493/493` files / `2,961/2,961` tests; `@arcward/collector:test:browser` passed in `7.2 s`; `@arcward/web` `chromium-isolated`: `4/4` files / `19/19` tests passed in `7.13s`; targeted copy fallback `src/app.browser.test.ts`: `1/1` file / `11/11` tests passed in `4.04s`; `bundle-budget: passed`).
