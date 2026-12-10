# 2026-12-10 — `packages/sim/src/replay`: Decode/buffer/replay DoS caps, array/dimension validation & partial-world anchor capture hardening

- **Agent:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-sim-replay-bounds-codec-hygiene-polish`
- **Scope:** `packages/sim/src/replay/{types.ts,codec.ts,ring-buffer.ts,replayer.ts,index.ts,public.ts,replay.test.ts}`

## What changed
1. **Bounded decode & buffer DoS caps (`types.ts`, `index.ts`, `public.ts`):**
   - Exported `CRASH_REPLAY_MAX_DECODE_CHARS = 65_536` and `MAX_REPLAY_BUFFER_CAPACITY = 108_000` (30 minutes at 60 Hz).
2. **Pre-allocation decode & codec hardening (`codec.ts`):**
   - Enforced `CRASH_REPLAY_MAX_DECODE_CHARS` inside `decodeBase64Url` (`RangeError`) BEFORE allocating `Uint8Array` so oversized untrusted strings cannot trigger multi-MB allocations.
   - Bounded `ByteReader.str()` varint string length to `4_096` bytes (`RangeError`).
   - Rejected array inputs for `trace`, `trace.anchor`, and `trace.anchor.spec` in `encodeCrashReplay` and `encodeCrashReplayTs` (`TypeError`) while preserving byte-for-byte WASM encoder parity (`wasm.ts` & `.wasm` untouched).
3. **OOM capacity cap & partial-world resilience (`ring-buffer.ts`):**
   - Bounded `new InputRingBuffer(capacity)` to `1..MAX_REPLAY_BUFFER_CAPACITY` (`RangeError`).
   - Rejected arrays in `writeAnchorInto` and guarded missing `world.view`/`world.clock`/`world.fly`/`world.input` sub-objects inside `captureCrashReplayAnchor`, `copyWorldToMutableAnchor`, and `InputRingBuffer.record()` so crash-time capture never throws secondary `TypeError`s.
4. **Headless replay bounds & input validation (`replayer.ts`):**
   - Rejected array `trace`/`anchor`/`spec`, non-positive/non-finite `anchor.spec.{radiusM,widthM,circumferenceM}`, and `ticks.length > MAX_REPLAY_BUFFER_CAPACITY` (`TypeError`/`RangeError`).
   - Guarded non-array `systemsFactory()` returns, non-object/array `options`, non-function `onWorldInit`, and clamped extreme per-tick `dtS` (`Math.min(10, t.dtS)`).
5. **Regression tests (`replay.test.ts`):**
   - Added tests covering pre-allocation decode DoS cap, `InputRingBuffer` OOM cap, array & non-positive dimension rejection, oversized tick array cap, non-array `systems` / huge `dtS` tolerance, and partial-world anchor capture & recording.

## Verification & measurements
- `./node_modules/.bin/biome check packages/sim/src/replay/`: **11 files, 0 issues**
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root packages/sim --project node src/replay/`: **2/2 files, 18/18 PASS**
  - `wasm.test.ts`: **6/6 PASS** (byte-for-byte TS/WASM parity preserved)
  - `InputRingBuffer.record`: `0.115 us/tick` (budget `< 20 us/tick`)
- `node tools/check/src/cli.ts`: **17/17 PASS**
