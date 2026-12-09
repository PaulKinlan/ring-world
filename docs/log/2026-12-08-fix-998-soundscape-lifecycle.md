# Log — Fix `#998` soundscape worklet int32 seq wraparound & `safeTeardownWorklet` lifecycle

- **Date:** 2026-12-08
- **Tool / Model:** `antigravity hydrogen-l-tf-xhigh`
- **Issue:** `#998` (`bug,found,size-S`)
- **PR:** `#1001` (`Closes #998`, branch `antigravity/fix-998-soundscape-lifecycle`)
- **Scope:** `packages/audio/src/soundscape/{worklet.ts,start.ts,worklet.test.ts,start.test.ts}`, `docs/log/2026-12-08-fix-998-soundscape-lifecycle.md`

## What Changed

1. **`packages/audio/src/soundscape/worklet.ts`:** Updated `if (m.seq > 0)` to `if (m.seq !== 0 && Number.isFinite(m.heightM) && Number.isFinite(m.speedMps))` so live motion continues updating across wrapped signed int32 `SEQ_INDEX` snapshots (matching sibling `ambience/worklet.ts` and `worklet/wind.ts`) without latching non-finite motion values.
2. **`packages/audio/src/soundscape/start.ts`:** Reused shared `safeTeardownWorklet` and `nextUnderrunDelta` from `packages/audio/src/lifecycle.ts` (matching sibling `start.ts`, `ambience/start.ts`, and `chimes/start.ts`), guarded `baseUnderruns` initialization + post-`addModule` re-baseline with `Number.isFinite`, added post-`await` `stopped || failed` node cleanup, and added idempotent `onprocessorerror` / `ready.catch` guards.
3. **Tests:** Added `packages/audio/src/soundscape/worklet.test.ts` (`SEQ_INDEX = -2` + `NaN` motion preservation) and regression test in `packages/audio/src/soundscape/start.test.ts` (`port.close()`/`node.disconnect()` throws still disconnect `output` idempotently; `underrunEvents` starting `NaN` -> finite `4` -> `NaN` recovers cleanly to `4`). Verified TDD red (`2 failed | 3 passed`) prior to fixing.

## Verification

- **`pnpm -s biome check packages/audio/`:** PASS (`55` files, `0` errors)
- **`node tools/check/src/cli.ts`:** PASS (`layers, imports, determinism, task files, wgsl`)
- **`pnpm -s turbo run typecheck --affected` (`@arcward/audio`, `@arcward/web`):** PASS (`2/2`)
- **`pnpm --filter @arcward/audio exec vitest run --project node`:** `14 passed (14)` files, `69 passed (69)` tests (`859 ms`)
- **`pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/soundscape/start.browser.test.ts`:** `1 passed (1)` file, `2 passed (2)` tests (`2.70 s`)
