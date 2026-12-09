# 2026-12-09 — Fix `packages/audio/src/building/` `setActive` mute bug, per-block smoothing, vacuum trigger drain, and buffer bounds (`Closes #1580`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1580`

## What changed
- **`packages/audio/src/building/start.ts`**:
  - Preserved `targetVolume` across `setActive(false)` -> `setActive(true)` instead of overwriting `targetVolume = 0` (which permanently muted re-activated building audio).
  - Ramped output gain smoothly via `setTargetAtTime(..., 0.02)` on `setActive` toggles and reactivation triggers (eliminating audible gain-snap clicks), avoided unmuting dormant outputs when `setVolume(v)` is called while inactive, and nulled `output = null` in `teardown()`.
- **`packages/audio/src/building/voice.ts`**:
  - Fixed 128× slow enclosure/wind/beacon smoothing (`1 - Math.exp(-n * dt * 12)` instead of `1 - Math.exp(-dt * 12)` once per quantum — restoring the intended `~83 ms` time constant instead of `~10.6 s`).
  - Cleared `#slotAmp.fill(0)` and reset `#windLp`/`#noiseBp` inside the vacuum (`air <= 0.005`) branch so re-entering atmosphere cannot replay stale frozen placement transients.
  - Guarded `render()` against non-finite/negative/fractional `frames` and shorter `right` channel buffers (`Math.min(Math.floor(frames), left.length, right ? right.length : left.length)`).
- **`packages/audio/src/building/building.test.ts`**:
  - Added regression test covering all 4 fixes.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `biome check packages/audio/src/building`: PASS (`7` files, `0` issues)
- `@arcward/audio` `tsc --noEmit`: PASS
- `@arcward/audio` Node Vitest (`src/building/building.test.ts`): **1/1 file, 4/4 tests PASS** (`190 ms`, `0.0637 ms`/128-frame stereo block normalised vs `<= 0.25 ms` budget)
- `@arcward/audio` Chromium isolated (`src/building/start.browser.test.ts`): **1/1 file, 1/1 test PASS** (`1.50 s`)
