# 2026-12-10 — fix(bench): scoreboard group budgets for coalesced `gpu.terrain` and `resolveAndPost` (Closes #4731)

- **Agent:** `player-controller` (`[antigravity opus-5.5-high]`)
- **Branch:** `antigravity/fix-4731-scoreboard-group-budgets`
- **Issue:** `#4731` (found by `@render-trees`, `#11684`)

## Problem

`tools/bench/src/scoreboard.ts` judged two things against the wrong ceilings compared with `GPU_PASS_BUDGETS_MS` in `packages/core/src/budgets.ts`:

1. `gpu.terrain` is one color pass that also draws trees and ground cover when they have no pass of their own. It was checked against `terrain` alone (2.2 ms hero), so Scoreboard v5's 2.39–4.38 ms read as `over` when the right budget is `terrain + treesAndGroundCover` (4.4 ms hero, 3.1 ms laptop).
2. `gpu.resolve` and `gpu.post` share one `resolveAndPost` ceiling (0.6 ms hero, 0.7 ms laptop). Each was checked against the whole ceiling on its own, so a combined 0.715–1.38 ms on Retina could show both rows as `pass`.

## Change

Only `tools/bench/src/scoreboard.ts` and `tools/bench/src/scoreboard.test.ts` changed. The `@arcward/tool-bench` layer-8 boundary still holds: no `@arcward/*` imports, and the numbers are mirrored from `budgets.ts`.

- `SCOREBOARD_GROUP_BUDGETS_MS`: `terrain`, `treesAndGroundCover` and `resolveAndPost` for both tiers, copied from `GPU_PASS_BUDGETS_MS`.
- Coalesced terrain: when a scene reports `gpu.terrain` and neither `gpu.trees` nor `gpu.groundcover` reports time (absent or `p50 = 0`), the `gpu.terrain` row is budgeted at `terrain + treesAndGroundCover`. The row carries `budgetNote` (`COALESCED_TERRAIN_NOTE`) and Markdown prints a one-line note under the table. With separate tree or ground-cover passes, `gpu.terrain` keeps its own line, and an explicit `gpu.terrain` override still wins.
- `resolveAndPost` group: each scene now has `groups`, a row summing the p50 of the `gpu.resolve` and `gpu.post` passes present, checked against the tier's `resolveAndPost` ceiling. The individual rows stay as before. Software adapters get `software-untrusted`, matching pass rows. Markdown adds a small group table after each scene's pass table.
- Cross-scene bottlenecks use the corrected `gpu.terrain` budget automatically.
- `gpu.tonemap` is left out of the group sum, because the issue defines the group as `gpu.resolve + gpu.post` and Scoreboard v5 treats `tonemap` as early-boot only.

## Tests (`scoreboard.test.ts`, 3 → 6 tests)

- Group numbers match `budgets.ts` for hero and laptop.
- Coalesced `gpu.terrain` on hero: 4.38 ms against 4.4 ms gives `pass` (delta −0.02), with the note set and the bottleneck budget at 4.4. On laptop: 3.0 ms passes and 3.2 ms is `over` against 3.1 ms. With separate passes, terrain stays at 2.2 ms. An override (2.5 ms) wins.
- `resolveAndPost`: 0.50 + 0.55 ms gives 1.05 ms, `over` against 0.6 ms even though both rows `pass`. On laptop, 0.65 ms against 0.7 ms passes. With one member there is still a group row; with none there are no groups. Software adapters get `software-untrusted`. The Markdown group table and the coalesced note are asserted exactly.

## Verification

- `pnpm exec biome check` on both files: clean (1 formatting fix applied).
- `@arcward/tool-bench` `lint`: 80 files clean. `typecheck`: pass.
- `vitest run --repeats 10 src/scoreboard.test.ts`: **1/1 file, 6/6 tests ×10 pass** (678 ms).
- `pnpm check --browser=none`: **pass in 10 s**. That covers `17/17` repo checks (`6.0 s`); `@arcward/tool-bench` lint, typecheck and `test:node` (**11/11 files, 62/62 tests**).
- `@arcward/tool-bench` `test:browser` (`vitest run visual/visual.test.ts`, Apple Metal 3 after merging `origin/main` `f3149dcf0` incl. `#4749`): **1/1 file, 14/14 tests** in 16.5 s (7/7 views PASS at 0.00%–0.01% diff).
- Full `pnpm check` on `5f1c2399f`: **pass in 21 s** (`[antigravity gemini-flash-next]`).
