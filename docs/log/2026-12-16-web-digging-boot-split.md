# Session Log: Modularize `apps/web/src/digging/boot.ts`

- **Date:** 2026-12-16
- **Issue:** Closes `#6993` (Refs `#5374`)
- **Author:** `[antigravity worker]`
- **Branch:** `antigravity/web-digging-boot-split-6993` (off `origin/main@4d1f5d1a3`, merged `origin/main@3b305a8ef`)

## Summary of Changes

Split `apps/web/src/digging/boot.ts` (`1,689` LOC) into cohesive, strictly acyclic `<= 600` LOC modules under `apps/web/src/digging/boot/` and removed `"apps/web/src/digging/boot.ts": 1689` from `tools/check/src/ratchets/god-files-allowlist.json` (`-1,689` cap LOC):

- `apps/web/src/digging/boot/types.ts` (`167` LOC): constants (`DIG_MISS_LABEL`, `DEFAULT_WEB_DIG_RADIUS_M`, `DEFAULT_WEB_DIG_STRENGTH`, `DIG_RETICLE_FLASH_MS`, `DIGGING_STATE_EVENT`, `BRUSH_KINDS`, `RADIUS_STEP_M`), controller/options/HUD interfaces, and small view/event helpers.
- `apps/web/src/digging/boot/hud.ts` (`590` LOC): co-located `DIGGING_HUD_STYLE_ID`, `DIGGING_HUD_CSS` (with Clean View `html.aw-clean` / `body.aw-clean` / `.aw-clean` rules next to persistent DOM mount per `clean-view-coverage.test.ts`), style ref-counting, and `mountDiggingHud`.
- `apps/web/src/digging/boot/hud-state.ts` (`115` LOC): `computeDigAimStatus`, `updateDiggingReticle`, and `refreshDiggingHudUi`.
- `apps/web/src/digging/boot/sync-ops.ts` (`358` LOC): `drainAndSyncDirtyChunks`, `resetWorldVolume`, `handleWorkerDigPatch`, `loadPersistedRing`, and `handleDigRingChange`.
- `apps/web/src/digging/boot/apply-ops.ts` (`257` LOC): `executeDigAtView`, `executeApplyDigOp`, `executeUndoDig`, `executeClearAllDig`, and salvage-yield dispatch.
- `apps/web/src/digging/boot.ts` (`591` LOC): barrel preserving 100% of value/type exports and implementing `attachDiggingBridge`.
- `apps/web/src/digging/boot-barrel.test.ts` (`69` LOC): export parity, strict `<= 600` LOC checks, and DFS acyclic import DAG verification across `boot.ts` and `boot/*.ts`.

## Verification

- `pnpm --filter @arcward/web exec vitest run --project node src/digging/ src/flags/clean-view-coverage.test.ts src/m2-m6-boot-guards-p2.test.ts src/shared-edits/player-tools.test.ts src/skeleton/bare-launchers.test.ts`: `8/8` test files, `38/38` tests passed (`6.67s`).
- `pnpm --filter @arcward/web typecheck` and `node tools/check/src/cli.ts`: passed (`24/24` repo checks).
- Stage-1 off-GPU `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`: passed on `b8823ed2a` in `51 s` (`repo checks: passed in 4.3 s`; `@arcward/web:test:node`: `490` files / `2,955` tests passed; `Tasks: 7 successful, 7 total`; `bundle-budget: passed`).
- Stage-2 Chromium + full `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict`: passed on merged head `c03faf28f` in `148 s` (`repo checks: passed in 6.3 s`; `@arcward/tool-check:test:node`: `33` files / `241` tests passed; `@arcward/web:test:node`: `491` files / `2,957` tests passed; `@arcward/collector:test:browser` passed; `@arcward/web` `chromium-isolated`: `147/147` files / `517/517` tests passed; copy fallback: `22 passed | 1 skipped (23)` files / `76 passed | 2 skipped (78)` tests; `browser tests (full): passed in 100.8 s`; `bundle-budget: passed`).
