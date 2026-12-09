# 2026-12-09 — Zero-alloc `InputRingBuffer.record()`, small-capacity epoch wrap, and press/move/anchor guards in `sim/replay` (`Closes #1667`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-craft`)
- **Issue:** Closes `#1667`

## What changed
- **`packages/sim/src/replay/ring-buffer.ts`:**
  - Replaced `quantizeDeltaWithResidual()`'s 3 per-tick `[q, rem]` tuple array allocations (`180` allocs/s) with a module-level pre-allocated `quantScratch` object (`quantizeDeltaWithResidualInto`), making `InputRingBuffer.record()` genuinely zero-allocation (`0.097 us/tick`).
  - Sized `#epochs` to `Math.max(EPOCH_SLOTS, Math.ceil(capacity / this.#epochInterval) + 1)` and wrapped `#epochWrite` against `this.#epochs.length`, so small ring capacities (`9..17`, e.g. `capacity = 11`) retain their complete circular window across wrap.
- **`packages/sim/src/replay/codec.ts`:**
  - Added `clampU8Codec` (`[0, 255]`) and `clampI32Codec` (`[-2147483648, 2147483647]`) and applied them consistently across `isSteadyRepeat` and `encodeTickStream`, preventing negative press deltas (`-1 & 0xff -> 255`) and overflowing press/look deltas from silently wrapping.
- **`packages/sim/src/replay/replayer.ts`:**
  - Clamped `dJumpPresses`, `dFlyTogglePresses`, and `dSurveyPresses` to `[0, 255]` (`clampPressDelta`, eliminating `(-1) >>> 0 -> 4294967295` phantom presses), clamped `moveX`/`moveY` to `[-1, 1]`, guarded `buttons` finiteness, and sanitized non-finite `anchor.spawn` / `anchor.look` before calling `setRing(...)`.
- **`packages/sim/src/replay/replay.test.ts`:**
  - Added regression test verifying `capacity = 11` wrap retains all 11 ticks, codec clamps negative/overflowing press & `i32` look deltas cleanly, and `replayCrashTrace` prevents negative press wrap, clamps `moveX`/`moveY`, and sanitizes non-finite anchor coordinates.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `@arcward/sim` `tsc --noEmit` & `biome check .` (`187` files, `0` issues): PASS
- `@arcward/sim` Node Vitest (`src/replay/replay.test.ts`): **1/1 file, 10/10 tests PASS** (`InputRingBuffer.record = 0.097 us/tick` vs `20 us/tick` real budget)
