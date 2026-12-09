# 2026-12-09 — `sim/replay` & `sim/atlas` Follow-up Audit (`#2199`, `Refs #1644`, `Refs #736`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-sim-replay-atlas-followup`
- **Scope:** Post-merge hardening & WASM/TS parity audit of PR `#2199` (`707638e8`) across `packages/sim/src/replay/` and `packages/sim/src/atlas/`, plus a WAT/WASM viability scout for both subfolders (`Refs #736`).

## What Was Found & Fixed (`Refs #1644`)

1. **`packages/sim/src/replay/wasm.ts` — null/non-object tick guard in `tryEncodeCrashReplayWasm`:**
   - PR `#2199` guarded null/non-object entries inside `encodeTickStream` (`EMPTY_TICK`), but `tryEncodeCrashReplayWasm` still dereferenced `t.buttons` directly, throwing a `TypeError` and aborting the WASM fast path whenever a trace contained sparse/nullish tick slots.
   - Added `EMPTY_WASM_TICK` and normalized each tick entry in `tryEncodeCrashReplayWasm` so sparse/nullish traces encode identically via WASM without silently falling back to TS.
2. **`packages/sim/src/replay/codec.ts` — WASM/TS RLE parity & `RingSpec` `NaN` sanitization:**
   - `isSteadyRepeat` previously checked `t.dtS === undefined && t.mode === undefined && t.flySpeed === undefined`, diverging from `encodeTickStream` and `tryEncodeCrashReplayWasm` / `codec-kernel.wat`, which treat non-finite/`<= 0` `dtS` and non-finite `flySpeed` as absent (`hasDt = false`, `hasFlySpeed = false`). Aligned `isSteadyRepeat` with those presence rules so TS and WASM emit identical RLE streaks even on malformed numeric `dtS`/`flySpeed`.
   - `writeRingSpec` used `??` for `gravityG`, `spinMps`, `rotationS`, `star.*`, `light.{plates,orbit,artificial}.*`, `oceanFraction`, `atmosphere.*`, and `rimWallHeightM`, which would pass `NaN` through `f64` encoding and later fail `readRingSpec` finite checks. Switched those numeric sub-fields to `safeFinite(...)` while keeping strict finite checks on `radiusM`, `widthM`, and `circumferenceM`.
3. **`packages/sim/src/atlas/state.ts` — `-0 -> +0` normalization in `stepAtlas`:**
   - Normalized `j` in `stepAtlas` (`const j = rawJ === 0 ? 0 : rawJ`) so edge cases where `rt.maxAbsJ === 0` cannot record a `-0` sector coordinate.
4. **Regression tests:**
   - Added WASM vs TS byte-exact parity coverage for null/sparse ticks, non-finite `dtS`/`flySpeed`, and `NaN` `star`/`atmosphere` spec fields in `packages/sim/src/replay/wasm.test.ts`.
   - Added `NaN` optional `RingSpec` roundtrip coverage in `packages/sim/src/replay/replay.test.ts`.
   - Added negative `snapRad` guard coverage in `packages/sim/src/atlas/atlas.test.ts`.

## WAT / WASM Scout (`Refs #736`)

- **`packages/sim/src/replay/`:** Already ships `packages/sim/src/replay/wasm/codec-kernel.wasm` (`2,007 B`) accelerating RLE/delta-varint encoding + base64url emission; fixing `tryEncodeCrashReplayWasm` and `isSteadyRepeat` closes parity gaps on malformed inputs. `InputRingBuffer.record` runs at `0.101 us/tick` (vs `< 20 us/tick` budget). No further WAT module needed.
- **`packages/sim/src/atlas/`:** `stepAtlas` already runs at `0.0209 ms/tick` (vs `0.1 ms` budget), and `snapFeatureOnRay` runs once per survey ray click over a bounded JS candidate array (`Feature` objects with nested `pos` / string/object structure). Marshaling candidate objects into linear memory would add allocation/copy overhead for no material win (`< 1.8x`). Verdict: **no WASM module warranted** for `sim/atlas`.

## Checks

Re-run cleanly after the final edit:

- `pnpm --filter @arcward/sim exec biome check .` — `Checked 230 files`, 0 errors
- `pnpm --filter @arcward/sim exec tsc --noEmit` — pass
- `pnpm --filter @arcward/sim exec vitest run src/replay/replay.test.ts src/replay/wasm.test.ts src/atlas/atlas.test.ts` — `3` files / `33` tests passed
- `pnpm --filter @arcward/sim exec vitest run --project node` — `47 passed | 1 skipped (48)` files, `409 passed | 1 skipped (410)` tests (`src/water/capture.test.ts` pre-existing skip)
- `node tools/check/src/cli.ts` — `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`
