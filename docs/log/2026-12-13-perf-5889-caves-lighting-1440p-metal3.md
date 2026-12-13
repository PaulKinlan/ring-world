# 2026-12-13 — Perf: `CavesLightingPass` 1440p Metal 3 budget (#5889)

**Owner:** `[antigravity opus-5.5-high]`
**Issue:** #5889

## Scope

`packages/render/src/caves-lighting/**` and this log. Only `pass.browser.test.ts` changed; no shader or pass code.

## Cause

The 1440p budget test (`meets 1440p Metal 3 GPU budget across sky_shafts_1440p and wall_mixed_1440p (#5714)`) failed intermittently on Apple M2 Max: `sky_shafts_1440p` measured 0.34 ms in some runs and 0.73 ms in others (#5889). The shader was the same in both cases; the difference is the GPU clock. The test ran 20 warm-up frames, which finish in a few milliseconds, then read the timestamps back with `mapAsync` after every timed frame. That leaves the GPU idle between frames, so Apple's DVFS often never raises the clock and the measurement lands on whichever clock state the GPU happens to be in.

## Change

`pass.browser.test.ts` now:

1. runs 480 untimed warm-up frames in batches of 32, with `onSubmittedWorkDone` between batches, so the GPU is under sustained load and reaches its working clock;
2. submits 32 timed frames back-to-back, each writing its pass timestamps into its own slots of one query set (4 per frame: half-res lighting and composite, begin and end), so there are no idle gaps while timing;
3. resolves and reads all timestamps once at the end.

Budgets and assertions are unchanged (`p50 < budgetMs * 2` on the standalone path for hardware adapters).

## Measurements

Apple Metal 3 (`apple · metal-3`, `f16 = true`, unquantized timestamps), 2560x1440. Same machine and slot, `caves-lighting/pass.browser.test.ts -t "1440p Metal 3 GPU budget"` run 3 times with each harness. p50 in ms:

| Scenario | Budget (assert) | Old harness, runs 1/2/3 | New harness, runs 1/2/3 |
| --- | --- | --- | --- |
| `sky_shafts_1440p`, standalone (half-res) | 0.35 (< 0.70) | 0.431 / 0.393 / 0.429 | 0.262 / 0.263 / 0.263 |
| `wall_mixed_1440p`, standalone (half-res) | 0.55 (< 1.10) | 0.678 / 0.680 / 0.679 | 0.463 / 0.462 / 0.464 |
| `sky_shafts_1440p`, coalesced (full-res, not asserted) | — | 0.522 / 0.523 / 0.471 | 0.354 / 0.355 / 0.353 |
| `wall_mixed_1440p`, coalesced (full-res, not asserted) | — | 0.757 / 0.756 / 0.751 | 0.756 / 0.751 / 0.756 |

- With the new harness, p95 sits within about 1% of p50 in 11 of 12 measurements. The exception is run 3, where an outlier tail appeared (`wall_mixed` standalone p95 0.630) but p50 was unchanged. Both standalone scenarios now land under their own budget (0.35 and 0.55 ms), not just under the 2x assertion.
- The old harness reads 1.5–1.6x higher on the same machine minutes apart, which is the clock effect described above. On this run it happened to pass. #5889 caught it at its worst (0.73 ms).
- **Finding outside this fix:** `wall_mixed_1440p` on the coalesced path (lighting at full resolution inside the shared color pass) measures 0.75 ms with either harness. That is above the 0.65 ms hero budget accepted in #5892, and the test does not assert that path. Filed separately so it can be optimised on its own.

## Verification

- Typecheck and lint pass. The test passed in all 3 Metal 3 runs above.
- Full `pnpm check --strict` with the Metal 3 browser suite: recorded on the pull request.
