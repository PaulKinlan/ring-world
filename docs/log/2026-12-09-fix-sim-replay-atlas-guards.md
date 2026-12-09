# 2026-12-09 — Harden `@arcward/sim` crash replay and ring atlas modules

- **Agent:** `[antigravity gemini-4-neon]` (`markings-ui`)
- **Branch:** `antigravity/fix-sim-replay-atlas-guards`
- **Scope:** Strictly inside `packages/sim/src/{replay/{codec.ts,replayer.ts,ring-buffer.ts,replay.test.ts},atlas/{atlas.ts,snap.ts,state.ts,atlas.test.ts}}`

## What changed

1. **Crash replay guards (`packages/sim/src/replay/`):**
   - `ring-buffer.ts`: fixed `dtOrMarkers === null` crash (`null !== undefined` dereferenced `null.dtS`) in `InputRingBuffer.record()`; guarded nullish `world`/`input`/`consumed`/`anchor` across `captureCrashReplayAnchor()`, `reset()`, and `record()`; checked `world.ring != null`.
   - `replayer.ts`: validated `trace`/`trace.anchor`/`trace.anchor.spec`/`systemsFactory` upfront (`TypeError`), guarded nullish `options`, handled non-array `ticks` and nullish tick entries cleanly, and sanitized non-finite `anchor.initialButtons`.
   - `codec.ts`: validated `trace`/`trace.anchor`/`trace.anchor.spec` in `encodeCrashReplay()`; guarded nullish `spec.star`/`spec.atmosphere`/`spec.light` and non-`bigint` `spec.seed` in `writeRingSpec()` (preserving raw numeric `f64` fields so decoder validation tests remain intact); sanitized non-finite anchor pose/time fields in `writeAnchor()`; guarded nullish tick entries in `isSteadyRepeat()` and `encodeTickStream()`.
2. **Ring atlas guards (`packages/sim/src/atlas/`):**
   - `atlas.ts`: fixed `withinArrivalHeight()` returning `false` when `feature.sizeM` is `NaN` (`Math.max(8, NaN) = NaN`) and guarded nullish `feature`/`pos`; wrapped `String(label)` in `try/catch` inside `sanitizeLabel()` for null-prototype/throwing objects; guarded `takePendingSnapshot(NaN)` (preventing `#lastSyncTick = NaN` poisoning) and rebased backward tick jumps.
   - `snap.ts`: guarded nullish `spec`/`origin`/`dir`/`candidates` and nullish candidate entries in `snapFeatureOnRay()`, clamped `snapRad` to `Math.PI` (preventing `snapRad > PI` cosine wraparound), and computed `cosAngle` with overflow-safe `(ds / dist) * dx + (du / dist) * dy + (dh / dist) * dz`.
   - `state.ts`: added component-wise `safeAlongM(pos, C)` (preventing `absS()` `Infinity` overflow on extreme `pos.ts0` from dropping sectors/refs), switched `stepAtlas()` horizontal distance check from `ds*ds + du*du` to overflow-safe `Math.hypot(ds, du) > f.sizeM`, guarded nullish `world`/`spec` in `atlasEnabled()`/`ringKeyForSpec()`, and isolated throwing `featuresNear()`, `nowMs()`, and `ringKey()`.

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS**
- `tsc -p packages/sim/tsconfig.json --noEmit`: **PASS**
- `biome check` across all 8 touched `.ts` files: **0 issues**
- Node Vitest (`packages/sim`, `--project node`): `src/replay/replay.test.ts` + `src/atlas/atlas.test.ts` **2/2 files, 27/27 tests PASS** (`1.22 s`; `InputRingBuffer.record: 0.094 us/tick` vs `20 us/tick` budget; `sim-atlas tick: 0.0204 ms/tick` vs `0.1 ms` budget)
