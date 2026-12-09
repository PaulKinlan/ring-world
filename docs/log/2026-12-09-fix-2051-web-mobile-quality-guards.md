# 2026-12-09 — Fix #2051: web/mobile/quality governor, tier, and unsupported screen guards

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Issue:** #2051
- **Scope:** `apps/web/src/mobile/quality/{governor.ts,tier.ts,unsupported.ts,governor.test.ts,tier.browser.test.ts}`

## Changes
1. **`apps/web/src/mobile/quality/governor.ts`:**
   - Sanitized all numeric constructor options (`downAboveMs`, `downWindowMs`, `upBelowMs`, `upHoldMs`, `minStepGapMs`, `failedProbeHoldMs`, `maxProbeHoldMs`) against `NaN`/non-finite/negative values via `finitePos` / `finiteNonNeg`.
   - Wrapped `opts.now()` in `safeNow()` so non-finite or throwing clock readings fall back to the last finite timestamp instead of poisoning `lastStepAt`/`upBlockedUntil` with `NaN`, and rebased `lastStepAt` / `upBlockedUntil` on backward clock jumps so cooldown and probe holds never stall.
   - Capped `recent` window history (`MAX_RECENT_WINDOWS = 512`), added overflow-safe normalized fallback for extreme `p95 * span` products, and updated internal state before invoking isolated `try/catch` `opts.onScale`.
2. **`apps/web/src/mobile/quality/tier.ts`:**
   - Guarded `sink.write()` against non-array `records`, nullish items, and non-finite `r.t` (preventing permanent `lastT = NaN` poisoning), and reset governor windows on backward/non-positive `span` or non-finite `r.count`.
   - Guarded `refreshFromIntervals()` against non-array/non-finite inputs, `browserTierEnv()` against missing `navigator`, `onScale` against throwing/non-finite `getBoundingClientRect()` or `render.send()`, and `raf` `tick()` against non-finite timestamps.
   - Restored original `boot.workers` in `configureTier.dispose()`, made `applyTier` teardown idempotent, and isolated every teardown step in `try/catch`.
3. **`apps/web/src/mobile/quality/unsupported.ts`:**
   - Guarded `browserInfo()` and `classifyFatal()` against non-string inputs.
   - Guarded `showUnsupported()` against non-string `href`, synchronous throws or non-thenable returns from `navigator.clipboard.writeText()`, missing `doc.body`, and `root.remove()` errors.
4. **Tests (`governor.test.ts`, `tier.browser.test.ts`):**
   - Added regression tests covering `NaN` options, `NaN`/throwing/backward clocks, overflow `p95`, throwing `onScale`, `NaN` & backward `render.interval` timestamps, non-string `browserInfo`/`classifyFatal`, non-array `refreshFromIntervals`, and idempotent teardown.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS
- `./node_modules/.bin/biome check` on all 5 files: PASS (`0` issues)
- `./node_modules/.bin/vitest run --root apps/web --project node src/mobile/quality/governor.test.ts`: **1/1 file, 14/14 tests PASS** (`8 ms`)
- `./node_modules/.bin/vitest run --root apps/web --project chromium-isolated src/mobile/quality/tier.browser.test.ts`: **1/1 file, 13/13 tests PASS** (`23 ms`)
- `./node_modules/.bin/vite build apps/web`: PASS (`657 ms`)
