# Log: `web-survival-flag` (`#1379`)

- **Date:** `2026-12-09`
- **Tool / Model:** `[antigravity gemini-flash-next]` (`worldgen-terrain`)
- **Task Spec:** `docs/tasks/web-survival-flag.md` (Wave 20, M5-A/B, `?flags=survival`)
- **Issue:** `#1379`

## Summary of Changes

Implemented and directly wired the lazy opt-in `?flags=survival` web bridge connecting `sim-survival` (`#1336`), `ui-survival` (`#1345`), `sim-inventory` (`#1358`), and `ui-inventory` (`#1360`) with zero compatibility mirrors remaining (`mirror.ts` deleted):

- [`docs/tasks/web-survival-flag.md`](../tasks/web-survival-flag.md): Task specification (`web-survival-flag`, Wave 20, M5), including `apps/web/src/flags/survival.browser.test.ts` under `owns`.
- [`apps/web/src/flags/survival.ts`](../apps/web/src/flags/survival.ts): Auto-discovered `SURVIVAL_FLAG = 'survival'` entry calling dynamic `import('../survival/boot.ts')` only when `?flags=survival` is active (`0` runtime cost and `0` startup code when disabled).
- [`apps/web/src/survival/boot.ts`](../apps/web/src/survival/boot.ts): `attachSurvivalBridge` wired directly to `@arcward/sim` (`createSurvivalState`, `stepSurvivalState`, `computeAlertLevel`, `DEFAULT_SURVIVAL_TUNING`, `createInventoryPack`, `grantPackItem`, `consumePackItem`, `craftPackRecipe`, `dropPackSlot`, `syncRecipeStatusList`, `exportInventorySnapshot`, `importInventorySnapshot`, HUD/action/ready event constants), driving `lightAtInto`, air density/shelter/freshwater exposure, interactive survival & crafting/consumption actions, `localStorage` persistence keyed per `ringKey(spec)`, `onRingChange` resets, clean deactivation on `stop()`, snapshot-safe `sampleNow()` / `getSnapshot()`, and collision-free `KeyB` visibility toggle (`shouldIgnoreSurvivalHotkey`).
- Tests:
  - [`apps/web/src/flags/survival.test.ts`](../apps/web/src/flags/survival.test.ts): Node unit tests for opt-in lazy loading, dormant off-flag behavior, and immediate cleanup.
  - [`apps/web/src/survival/boot.test.ts`](../apps/web/src/survival/boot.test.ts): Node unit tests for `READY` replay, `drink`/`eat`/hand-craft actions, `KeyB` guards, ring switch isolation, and `@arcward/perfkit` poll budget.
  - [`apps/web/src/flags/survival.browser.test.ts`](../apps/web/src/flags/survival.browser.test.ts): Chromium integration test mounting real `@arcward/ui` `ui-survival` and `ui-inventory` panels and verifying dormant state when off, lazy boot on `?flags=survival`, `Drink` + `hand-trail-ration` crafting UI actions, `KeyB` hotkey guards, ring switch isolation, and clean `stop()`.

## Verification & Measurements

Verified on `antigravity/feat-web-survival-flag` after merging `origin/main` (including `#1336`, `#1345`, `#1358`, and `#1360`), deleting `apps/web/src/survival/mirror.ts`, and final edits:

| Check | Result | Notes |
| --- | --- | --- |
| `biome check` | PASS | `0` errors, `0` warnings (`5` files + doc log) |
| `node tools/check/src/cli.ts` | PASS | Layers, imports, determinism, task files, wgsl, lockfile, decisions |
| `pnpm --filter @arcward/web typecheck` | PASS | `tsconfig.json` & `tsconfig.node.json` |
| `vitest --project node src/flags/survival.test.ts src/survival/boot.test.ts` | PASS (`6/6`) | Lazy flag gate, action events, `KeyB` guard, ring switch |
| `vitest --project node src/flags/` | PASS (`23/23` files, `69/69` tests) | Run prior to shallow snapshot spread in `boot.ts`; `survival.test.ts` re-verified after final edit |
| `vitest run src/flags/survival.browser.test.ts` (`chromium-isolated`) | PASS (`2/2`) | `71 ms` tests (`1.49 s` total) with live `@arcward/ui` panels in headless Chromium |
| `@arcward/perfkit` `sampleNow()` | PASS | **`2.17 us/poll`** (`raw 2.17 us`, `runnerFactor = 1.00`, budget `< 400 us`, CI cap `4 ms`) |
| `pnpm --filter @arcward/web build` | PASS | `590` modules (`609 ms`) |
