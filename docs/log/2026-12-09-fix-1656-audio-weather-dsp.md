# 2026-12-09 — Fix `#1656` (`packages/audio/src/weather/` mono `right === null` downmix, idle/vacuum SVF reset, cutoff caching, and `start.ts` pending-queue & `stats()` hardening)

**Tool / model:** `antigravity gemini-4-neon` (`scale-specs`)
**Issue:** `#1656`
**Branch:** `antigravity/fix-1656-audio-weather-dsp`

## What changed

1. **`packages/audio/src/weather/voice.ts`**
   - Collapsed to equal-power mono automatically when `right === null` (`const mono = p.mono || !hasRight;`) so right-panned thunderclaps (`pan = +1`) and stereo rain droplets are not silently dropped on mono outputs.
   - Reset all 4 rain SVFs (`#rainBandL`/`R`, `#rainShelterLpL`/`R`) whenever `#rainWasActive` in the early-return idle/vacuum silence branch (previously skipped on natural rain fade-out), reset `#thSubSvf`/`#thAirLp` and `#nextDropSamples = -1` on vacuum, and cleared `#nextDropSamples = -1` when rain is inactive.
   - Cached `#lastRainCutoffHz` and `#lastShelterCutoffHz` (invalidated to `-1` on SVF reset) to skip 4 redundant `Math.tan()` filter coefficient recomputations per steady-state audio quantum.

2. **`packages/audio/src/weather/start.ts`**
   - Coalesced pending `{ type: 'params' }` messages in-place and bounded queued `{ type: 'strike' }` entries (`MAX_PENDING_STRIKES = 16`, preserving `stats` requests) while `audioWorklet.addModule()` is pending.
   - Guarded `node.port.postMessage()` inside `send()` so detached-port errors do not throw from `setParams`/`scheduleThunder`, and ensured `stats()` deletes its `waiting` map entry and rejects cleanly when `send()` fails.

3. **`packages/audio/src/weather/weather.test.ts`**
   - Added deterministic unit tests for `right === null` hard-right thunder downmix, natural rain fade-out & vacuum SVF reset + clean recovery, pending `params` coalescing + `strike` bounding without dropping `stats`, and detached-port `stats()` rejection without throwing from `setParams()`.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio typecheck`: **PASS**
- `pnpm --filter @arcward/audio exec biome check .`: **PASS** (`114` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/weather/`: **PASS** (`1/1` file, `7/7` tests; 128-frame stereo rain+thunder `0.0218 ms/quantum` vs `0.15 ms` budget)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/weather/start.browser.test.ts`: **PASS** (`1/1` file, `2/2` tests, `683 ms`)
