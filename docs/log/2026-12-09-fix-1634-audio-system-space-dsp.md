# 2026-12-09 — Fix `#1634` (`packages/audio/src/system-space/` DSP isolation, pan hoisting, dormant draining, frames guard, and async `addModule` fencing)

**Tool / model:** `antigravity gemini-4-neon` (`scale-specs`)
**Issue:** `#1634`
**Branch:** `antigravity/fix-1634-audio-system-space-dsp`

## What changed

1. **`packages/audio/src/system-space/voice.ts`**
   - Guarded `render()` against non-finite (`NaN`, `±Infinity`), negative, zero, and fractional `frames` (`!Number.isFinite(frames) || frames <= 0`, clamped via `Math.floor(frames)`).
   - Isolated `EVENT_CODE_PLASMA_ENTRY` onto its own dedicated `#eventPlasmaFilter` `TptSvf` so simultaneous continuous re-entry plasma (`#plasmaShockFilter`) and one-shot plasma-entry events no longer double-step the same SVF on the same sample; flushed all 4 SVFs per rendered block and `.reset()` all 4 SVFs on transition to `silentNow`.
   - Hoisted `writeConstantPowerPan()` for active one-shot events out of the per-sample loop into preallocated `#evPanL` / `#evPanR` (`Float32Array(MAX_EVENT_SLOTS)`) computed once per block (zero allocations, eliminating up to 512 `cos`/`sin` calls per 128-frame quantum).
   - Drained `#evCode` when dormant (`!p.active && #masterSmooth < 1e-6`) so stale queued events neither waste CPU in silence nor replay on reactivation; dropped non-positive `intensity <= 0` triggers in `triggerEvent()` so they never steal audible slots; removed unused `smoothK`.

2. **`packages/audio/src/system-space/player.ts`**
   - Added monotonic `startGen` token incremented in `teardownWorklet()` and `ensureWorkletStarted()` (and reset `hasSent = false` in `teardownWorklet()`).
   - Fenced post-`await c.audioWorklet.addModule(workletUrl)` worklet construction, `onprocessorerror`, and `.catch()` failure handling with `gen === startGen` so rapid `active: false -> true` toggles while `addModule` is pending cannot spawn duplicate `AudioWorkletNode`s, connect to disconnected `GainNode`s, or poison an active startup on a stale rejection.

3. **`packages/audio/src/system-space/system-space.test.ts`**
   - Added deterministic unit tests covering non-finite/negative/fractional `frames`, zero-intensity trigger rejection, dormant event draining & silent reactivation, simultaneous continuous + one-shot plasma-entry panning/isolation, and stale async `addModule` resolution + rejection fencing.

## Verification

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio typecheck`: **PASS**
- `pnpm --filter @arcward/audio exec biome check .`: **PASS** (`114` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run --project node`: **PASS** (`23/23` files, `133/133` tests; `system-space.test.ts` `7/7`, 128-frame stereo block `36.16 us/block` vs `500 us` budget)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/system-space/start.browser.test.ts`: **PASS** (`1/1` file, `2/2` tests, `1.00 s`)
