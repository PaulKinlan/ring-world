# 2026-12-09 — Perf #1797: Synchronous `<= 4,096 B` WAT/WASM player capsule & heightfield-contact kernel

- **Tool / Model:** `[antigravity gemini-flash-next]` (swarm worker `render-terrain`)
- **Issue:** `#1797`
- **PR:** `#1799`
- **Branch:** `antigravity/perf-sim-player-wasm` (from `origin/main@994184c0`)

## Summary

Implemented a `3,712 B` (`<= 4,096 B`), zero-import synchronous `WebAssembly.Module` kernel (`packages/sim/src/player/wasm/capsule-kernel.wat`) with embedded byte module (`packages/sim/src/player/wasm/bytes.ts`), reproducible build/verify tool (`packages/sim/src/player/wasm/build.ts`), `workerd`-safe TS fallback bridge (`packages/sim/src/player/wasm.ts`), parity & Rule-9 budget tests (`packages/sim/src/player/wasm.test.ts`), and seamless runtime integration into `packages/sim/src/player/capsule.ts`.

### Exported WAT/WASM Kernel & TS Bridge
- **`packages/sim/src/player/wasm/capsule-kernel.wat` (`3,712 B` compiled `.wasm`, 1 memory page, `0` external host imports):**
  - `isWalkableNormal` & `evalWalkableNormalsBatch` (chunked up to `512` normals/call)
  - `evalRimClearance` (8 inner `0.7 * r` + 8 outer `r - 1e-4` rim probes)
  - `considerHemisphereBatch` (chunked up to `512` samples/call)
  - `stepCapsuleFlatBatch` (finite/param guards, floating-origin flat-plane step/jump/snap, `$wrap_origin_s`, and `$maybe_rebase` across small & great rings)
  - `beginCapsuleStep` & `resolveSlideHit` (slide-sweep velocity projection & post-hit position integration for general `Ground` surfaces)
- **`packages/sim/src/player/wasm.ts`:**
  - `getCapsuleWasmRuntime()`, `setForceCapsuleTsFallback()`, `isCapsuleWasmActive()`
  - `evalHemisphereBatch()`, `evalWalkableNormalsBatch()`, `stepFlatCapsuleBatch()`, `evalRimClearanceSample()`
- **`packages/sim/src/player/capsule.ts`:**
  - Registers pristine `createFlatGround` instances in a `flatGroundMeta` `WeakMap`; `stepCapsule` runs pristine flat-ground steps directly through `rt.exports.stepCapsuleFlatBatch(1, ...)` while safely bypassing to the standard ground-sweep loop if `ground.sweepCapsule` has been overridden/spied.
  - Non-flat general `Ground` steps execute sweep state init and slide projection via `rt.exports.beginCapsuleStep` and `rt.exports.resolveSlideHit`.
  - Left `localToRingPos` / `ringPosToLocal` (lines 105–219) untouched to avoid overlapping `#1790`.

### Optimization Decision: Keep TS Rim Loop in `evalClearance`
- Marshaling 16 JS heightfield probes per bisection step (`17` calls per `sweepCapsule`) across JS->WASM measured `0.83x` slower than V8 inline TS arithmetic.
- Kept the 16-point `evalClearance` sample loop directly in TS and eliminated per-call temporary object allocations (`{ dhds, dhdu }` in `surfaceNormalAt`, double `{ ...to }` clones in `sweepCapsule`), while delegating flat single/batch steps, general slide-sweep integration, and batch hemisphere/walkable evaluations to WASM.

## Node Benchmarks (Warmed `500` iters, WASM active vs `setForceCapsuleTsFallback(true)`)

Measured on macOS Node via scratch script comparing `setForceCapsuleTsFallback(false)` vs `setForceCapsuleTsFallback(true)` on the implemented code:

| Benchmark | Iterations | WASM (`us`) | TS fallback (`us`) | Speedup vs TS fallback |
| --- | ---: | ---: | ---: | ---: |
| `stepCapsule` flat single (stand) | 100,000 | `0.105` | `0.159` | `1.51x` |
| `stepCapsule` flat single (run) | 100,000 | `0.113` | `0.344` | `3.05x` |
| `stepFlatCapsuleBatch` (`1,000` ticks vs loop) | 300 | `22.569` (`22.6 ns/tick`) | `331.240` | `14.68x` |
| `evalHemisphereBatch` (`512` samples) | 10,000 | `0.799` | `1.569` | `1.96x` |
| `evalWalkableNormalsBatch` (`512` normals) | 10,000 | `1.961` | `8.463` | `4.32x` |
| `createHeightFieldGround sweepCapsule` | 3,000 | `9.010` | `9.943` | `1.10x` (`1.62x` vs pre-alloc `origin/main` `14.635 us`) |
| `stepCapsule` (`ramp30`) | 3,000 | `2.547` | `2.947` | `1.16x` (`1.81x` vs pre-alloc `origin/main` `4.621 us`) |

## Verification

- `node packages/sim/src/player/wasm/build.ts --check` -> `capsule-kernel.wasm: 3712 bytes (<= 4096)` (PASS, 0 imports, matches `bytes.ts`)
- `pnpm exec biome check packages/sim/src/player` -> `Checked 10 files in 35ms. No fixes applied.`
- `pnpm --filter @arcward/sim exec vitest run src/player/` -> `4 passed (4)`, `43 passed (43)` in `2.20s` (`capsule.test.ts` 14, `place.test.ts` 10, `wasm.test.ts` 5, `system.test.ts` 14 — `player controller tick (hilly ground): 25.65 us`)
- `pnpm --filter @arcward/sim typecheck` -> `tsc --noEmit -p tsconfig.json` PASS
- `pnpm --filter @arcward/sim lint` -> `Checked 195 files in 169ms. No fixes applied.`
- `pnpm --filter @arcward/sim test` -> `45 passed | 1 skipped (46)` (`src/water/capture.test.ts` skipped), `352 passed | 1 skipped (353)` in `14.93s`
- `node tools/check/src/cli.ts` -> `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm --filter @arcward/web build` -> `built in 772ms` PASS
