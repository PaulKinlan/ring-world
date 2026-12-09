# 2026-12-09 — Fix #2103: audio/echo-stones pre-boot replay race, isolated context/clock & nullish guards

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Issue:** #2103
- **Scope:** `packages/audio/src/echo-stones/{player.ts,types.ts,voice.ts,echo-stones.test.ts}`

## Changes
1. **`packages/audio/src/echo-stones/player.ts`:**
   - Fixed pre-boot `pending` replay race during `addModule()`: cleared stale pre-boot `pending` messages (`fadeStop`/`params`) when setting `pendingInitialTrigger` in `triggerPlayback()` so `play(A) -> stop() -> play(B)` while loading cannot kill `play(B)` after construction, and skipped superseded `{ type: 'params' }` messages on startup flush because `processorOptions.initialParams` already carries the latest `{ ...spatial }`.
   - Wrapped `createCtxFn()` and `nowFn()` (`safeNowMs()`) in `try/catch`; wrapped `resume()` and `close()` in `Promise.resolve(...)` to handle non-thenable returns safely; guarded nullish `opts` and `patch` in `createEchoStonePlayer()` and `updateSpatial()`.
2. **`packages/audio/src/echo-stones/types.ts` & `voice.ts`:**
   - Guarded `sanitizeEchoStoneParams()` and `mergeEchoStoneParams()` against nullish/non-object `input`/`patch`.
   - Guarded `softLimit()` against non-finite `raw` (`Infinity / Infinity = NaN`) and `EchoStoneVoice.render()` against nullish `left`.
3. **Tests (`echo-stones.test.ts`):**
   - Added regression test `#2103` covering pre-boot `play -> updateSpatial -> stop -> play -> updateSpatial` replay order, non-thenable `resume`/`close`, throwing `createContext`/`nowMs`, and nullish `patch`/`left`.

## Verification
- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: PASS
- `./node_modules/.bin/biome check packages/audio/src/echo-stones/`: PASS (`0` issues)
- `./node_modules/.bin/vitest run --root packages/audio --project node src/echo-stones/echo-stones.test.ts`: PASS
- `./node_modules/.bin/vitest run --root packages/audio --project chromium-isolated src/echo-stones/player.browser.test.ts`: PASS
