# 2026-12-09 — `test(render)`: migrate remaining `performance.now()` test usages onto `measureBudget` / `Date.now()` (`Refs #1039`, Part 3)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm builder `bank-lip`)  
**Issue:** `Refs #1039` (100% disjoint from PR #1076 and PR #1084)

## What changed

1. **`packages/render/src/world-markings/pass.browser.test.ts`:**
   - Migrated `buildStampAtlasTexture(MARKING_ATLAS_SIZE)` CPU timing onto `measureBudget` from `@arcward/perfkit` (`atlas=1.22ms` normalized).
   - Replaced the fallback wall-clock delta (used only when WebGPU `timestamp-query` is unavailable) with `Date.now()`.
2. **`packages/render/src/clouds/pass.browser.test.ts`, `water/pass.browser.test.ts`, `shadows/lit-wiring.browser.test.ts`, `waterfalls/pass.browser.test.ts`:**
   - Replaced `performance.now()` inside `waitFor` / polling timeout deadline loops with `Date.now()`, leaving zero `performance.now()` references across all 5 files (clearing the way for `#1114`).

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/render` `typecheck` & `lint` (`351` files, `0` issues): PASS
- `@arcward/render` Chromium WebGPU (`clouds/pass`, `water/pass`, `shadows/lit-wiring`, `waterfalls/pass`, `world-markings/pass`): **5/5 files, 16/16 tests PASS** (`6.45 s`)
- `grep -n "performance.now()"` across all 5 files: **0 matches**
