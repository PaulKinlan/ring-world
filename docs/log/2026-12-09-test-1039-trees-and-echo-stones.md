# 2026-12-09 — `test(render,ui)`: migrate final `trees` & `echo-stones` tests off `performance.now()` (`Refs #1039`)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)  
**Issue:** `Refs #1039` (100% disjoint from PR #1076, PR #1149, PR #1153, and all open PRs)

## What changed

1. **`packages/render/src/trees/pass.browser.test.ts`** (unlocked after `#1084` merged):
   - Switched `waitFor` timeout deadline from `performance.now()` to `Date.now()`.
2. **`packages/ui/src/panels/echo-stones/echo-stones.browser.test.ts`** (landed in `#1078`):
   - Migrated the 100-iteration active panel update CPU benchmark onto `measureBudget` from `@arcward/perfkit` (`raw=0.0454 ms norm=0.0454 ms/update`, runner `1.00x`, budget `< 0.20 ms`, 10× Rule 9 CI guard `< 2.0 ms`).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render` `typecheck` & `lint` (`353` files, `0` issues): PASS
- `@arcward/ui` `typecheck` & `lint` (`113` files, `0` issues): PASS
- `@arcward/render` Chromium WebGPU (`src/trees/pass.browser.test.ts`): **1/1 file, 8/8 tests PASS** (`warm encode CPU max=0.095 ms`)
- `@arcward/ui` Chromium (`src/panels/echo-stones/echo-stones.browser.test.ts`): **1/1 file, 5/5 tests PASS** (`raw=0.0454 ms norm=0.0454 ms/update`, runner `1.00x`)
- `grep -n "performance.now()"` across both files: **0 matches**
