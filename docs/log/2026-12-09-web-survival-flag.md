# Log: `web-survival-flag` (`#1379`)

- **Date:** `2026-12-09`
- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Task Spec:** `docs/tasks/web-survival-flag.md` (Wave 20, M5-A/B, `?flags=survival`)
- **Issue:** `#1379`

## Summary of Changes

Implemented the lazy opt-in `?flags=survival` web bridge connecting survival vitals and inventory HUDs (`PR #1336` / `#1345` / `#1358` / `#1360` staged via isolated Stage-1 compatibility mirror until merged onto `main`):

- [`docs/tasks/web-survival-flag.md`](../tasks/web-survival-flag.md): Task specification (`web-survival-flag`, Wave 20, M5).
- [`apps/web/src/flags/survival.ts`](../apps/web/src/flags/survival.ts): Auto-discovered `SURVIVAL_FLAG = 'survival'` entry calling dynamic `import('../survival/boot.ts')` only when `?flags=survival` is active (`0` runtime cost and `0` startup code when disabled).
- [`apps/web/src/survival/mirror.ts`](../apps/web/src/survival/mirror.ts): Isolated Stage-1 compatibility mirror matching `SURVIVAL_HUD_EVENT`, `SURVIVAL_READY_EVENT`, `SURVIVAL_ACTION_EVENT`, `INVENTORY_HUD_EVENT`, `INVENTORY_READY_EVENT`, `INVENTORY_ACTION_EVENT`, and `INVENTORY_ITEMS`/`INVENTORY_RECIPES` IDs from `#1336` and `#1358` (to be replaced with direct `@arcward/sim` imports once those upstream PRs merge).
- [`apps/web/src/survival/boot.ts`](../apps/web/src/survival/boot.ts): `attachSurvivalBridge` driving `lightAtInto`, air density/shelter/freshwater exposure, interactive survival & crafting/consumption actions, `localStorage` persistence keyed per `ringKey(spec)`, `onRingChange` resets, clean deactivation on `stop()`, and collision-free `KeyB` visibility toggle (`shouldIgnoreSurvivalHotkey`).
- Tests: `apps/web/src/flags/survival.test.ts` and `apps/web/src/survival/boot.test.ts`.

## Verification & Measurements

| Check | Result | Notes |
| --- | --- | --- |
| `biome check` (`5` files) | PASS | `0` errors, `0` warnings |
| `node tools/check/src/cli.ts` | PASS | Layers, imports, determinism, task files, wgsl, lockfile, decisions |
| `pnpm --filter @arcward/web typecheck` | PASS | `tsconfig.json` & `tsconfig.node.json` |
| `vitest --project node src/flags/survival.test.ts src/survival/boot.test.ts` | PASS (`6/6`) | Lazy flag gate, action events, `KeyB` guard, ring switch |
| `@arcward/perfkit` `sampleNow()` | PASS | **`2.70 us/poll`** (`runnerFactor = 1.00`, budget `< 400 us`, CI cap `4 ms`) |
| `pnpm --filter @arcward/web build` | PASS | `561` modules (`534 ms`) |
