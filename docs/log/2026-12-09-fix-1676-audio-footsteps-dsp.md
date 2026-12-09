# 2026-12-09 — Fix `#1676` (`packages/audio/src/footsteps/` mono `right === null` downmix, immediate vacuum silence, cadence overflow/NaN-height guards, and `start.ts` hardening)

**Tool / model:** `antigravity gemini-4-neon` (`scale-specs`)
**Issue:** `#1676`
**Branch:** `antigravity/fix-1676-audio-footsteps-dsp`

## What changed

1. **`packages/audio/src/footsteps/voice.ts`**
   - Collapsed stereo stride panning to equal-power mono automatically when `right === null` (`const mono = p.mono || !hasRight;`) so right-panned steps (`pan = +1`) are not silently dropped on mono outputs.
   - Immediately silenced and reset active voices when `airScale <= 0` (vacuum) even when entering vacuum mid-step.

2. **`packages/audio/src/footsteps/types.ts`**
   - Clamped `horizontalSpeedMps` in `advanceFootstepCadence()` (`<= 1e6`) and sanitized `state.distanceAccumM` against non-finite overflow so extreme speeds (`1e308`) never produce `Infinity % strideM = NaN`.
   - Avoided latching `hasLastHeight = true` / `lastHeightM = 0` when `input.heightM` is non-finite on initial frames.

3. **`packages/audio/src/footsteps/start.ts`**
   - Coalesced pending `{ type: 'params' }` updates in-place and bounded queued `{ type: 'trigger' }` entries (`MAX_PENDING_TRIGGERS = 16`, preserving `stats`) during `addModule()` startup.
   - Guarded `node.port.postMessage()` inside `send()` so detached ports do not throw from `setParams`/`trigger`, and ensured `stats()` deletes its `waiting` map entry and rejects cleanly on failure.
   - Added `output.gain.value = safe` fallback when `output.gain.setTargetAtTime` throws in `setVolume()`.

4. **`packages/audio/src/footsteps/footsteps.test.ts`**
   - Added deterministic unit tests covering `right === null` hard-right step downmix, mid-step vacuum silence, extreme-speed cadence recovery, non-finite initial `heightM` non-latching, pending `params` coalescing + `trigger` capping preserving `stats`, `setVolume()` fallback, and detached-port `stats()` rejection.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio typecheck`: **PASS**
- `pnpm --filter @arcward/audio exec biome check .`: **PASS** (`114` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run --project node src/footsteps/`: **PASS** (`1/1` file, `7/7` tests; 128-frame 4-slot stereo `0.0400 ms/quantum` vs `0.10 ms` budget)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/footsteps/start.browser.test.ts`: **PASS** (`1/1` file, `2/2` tests, `530 ms`)
