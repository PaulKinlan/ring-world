# 2026-12-11 — `light-ring-repairs` (#4935)

**Agent:** `[antigravity auto]` (`render-terrain`)  
**Issue:** `#4935` (`docs/tasks/light-ring-repairs.md`, wave 28, Idea G5 / `docs/design/55-repairs-you-can-see-from-anywhere.md`)  
**Branch:** `antigravity/feat-4935-light-ring-repairs`

## What changed

Implemented fault-aware lighting evaluation and uniform packing inside `packages/light/src/faults/**` (with minimal additive optional `faults` parameter wiring in `packages/light/src/light.ts` and public re-exports in `packages/light/src/index.ts`):

1. **`packages/light/src/faults/compile.ts`** (`compileRingFaults`, `resolveCompiledRingFaults`, `isCompiledRingFaults`):
   - Compiles a ring's `RingFault[]` + optional `RepairSet` into a compact, immutable **1024-bucket** O(1) circumferential lookup table (`bucketState`, `bucketDeadCore`, `bucketSunScale`, `bucketSkyScale`, `bucketMask`) plus flat SoA `Float64Array` spans (`starts`, `lengths`, `feathers`, `modes`) and a 24-bit `artificialDeadMask` for GPU uniform packing.
   - Strict scheme filtering:
     - `squares`: honours `shadow-plate` faults (`permanent-day` default, `permanent-night` explicit; opaque `permanent-night` wins commutatively on overlap).
     - `artificial` (`axis-line` & `track-sun`): honours `light-segment` faults, packing covered segment bits into `artificialDeadMask`.
     - `orbital`: ignores faults on standard orbital rings, and honours `light-segment` faults on axial-lit closed cylinders (`spec.lightSources` containing `{ kind: 'axial-line' }`, matching `worldgen-ring-faults` `#4934`).
     - `transit-line`, repaired faults (`isFaultRepaired`), and malformed entries are cleanly excluded.
   - Interior-feathered coverage (`feather = min(0.05 * length, 0.004)` strictly inside `[startNorm, startNorm + lengthNorm)`) gives exact `0` bleed outside the fault span, exact `1` across the ≥90% core, C1 `smoothstep` transitions at boundaries, and seamless wrapping across the `0 / 1` circumferential seam.
   - 1-slot MRU + `WeakMap` cache avoids recompilation when callers pass raw `LightFaultOptions` (`{ faults, repairs }`) on hot paths.
   - Handles `> 32` active faults via an explicit `BUCKET_OVERFLOW` / `DEAD_CORE_OVERFLOW` fallback.

2. **`packages/light/src/faults/eval.ts`** (`lightAtWithFaultsInto`, `evaluateLightWithFaultsInto`, `evaluateLightWithFaults`, `lightAtBatchWithFaultsInto`, `lightUniformsWithFaults`, `packLightUniformsWithFaults`):
   - **Zero overhead / bit-identical unfaulted path:** when no active faults exist (no faults supplied, only transit/mismatched faults, or all active faults repaired), `resolveCompiledRingFaults` returns `null` and delegates directly to the existing scheme evaluators (`Object.is` bit-identical across `sunDirLocal`, `sunVisible`, `skyLight`, and `Float32Array` uniform blocks).
   - **Scheme A (`squares`):** uniform core buckets (`BUCKET_PERM_DAY`, `BUCKET_PERM_NIGHT`) short-circuit eclipse trig cleanly (`sunVisible = 1, skyLight = 1` or `sunVisible = 0, skyLight = NIGHT_SKY_FLOOR`); boundary buckets blend smoothly with `spanCoverage`.
   - **Scheme C (`artificial`) & axial-lit cylinders:**
     - `axis-line` (and `orbital` + `axial-line` cylinders) darkens dead segments to `sunVisible = 0` while preserving Scheme C's 15% twilight neighbour spill (`±1/24` around the ring, collapsing to `NIGHT_SKY_FLOOR` in deep dead cores `BUCKET_DEEP_DEAD`). Precomputed `BUCKET_UNIFORM_AXIS` sky/sun scale factors eliminate per-sample neighbour lookups across uniform spill spans.
     - `track-sun` dims the moving sun down to `TRACK_DEAD_RAIL_EMBER` (`0.08`) whenever its rail position crosses an active dead segment span.
     - `lightUniformsWithFaults` / `packLightUniformsWithFaults` OR `compiled.artificialDeadMask` into `out[10]` (`deadMask`) and clear those bits from `out[11]` (`dimMask`), keeping GPU ground/arch/overview shaders in lockstep.
   - **Fused SoA batch (`lightAtBatchWithFaultsInto`):** computes `sNorm` once per point inside the single `LIGHT_WASM_MAX_BATCH` chunk loop, collects only non-clean indices into a packed `Uint32Array` scratch buffer (zero heap allocation), applies fault adjustments in-place on L1-resident WASM output buffers, and falls back transparently to pure TypeScript when WASM is unavailable (`setForceLightTsFallback(true)`).

3. **`packages/light/src/light.ts` & `packages/light/src/index.ts`**:
   - Added optional `faults?: CompiledRingFaults | LightFaultOptions` trailing parameter on `lightAtInto`, `lightAt`, and `lightUniforms` (zero cost when `undefined`).
   - Re-exported all fault compilation and evaluation APIs from `@arcward/light`.

4. **`packages/light/src/faults/faults.test.ts`** (written first, 5 comprehensive test suites):
   - Strict `Object.is` bit-identity when unfaulted, transit-only, mismatched-scheme, or fully repaired (scalar, structured input, batch, and uniforms).
   - Stalled shadow plates (`permanent-day`, `permanent-night`, `0 / 1` seam wrapping, partial repairs, overlap commutativity).
   - Dead artificial segments (`axis-line` core + 15% spill, `track-sun` `TRACK_DEAD_RAIL_EMBER`, `deadMask`/`dimMask` uniform packing + `sampleLightMirror` parity, and `orbital` + `axial-line` closed cylinder parity).
   - Scalar vs SoA batch parity, 36-fault `> 32` overflow handling, malformed entry tolerance, pure-TS fallback parity (`setForceLightTsFallback(true)`), and in-place buffer aliasing (`absSArr === outDirX`).
   - 16-fault overhead benchmark via `@arcward/perfkit` `measureBudget`.

## Before and after arch renders

Generated deterministically by evaluating `@arcward/light` (`lightAtWithFaultsInto`, `lightUniformsWithFaults`, `compileRingFaults`) across `1,024` circumferential samples before and after repairing one fault with `createRepairSet([fault.id])` (verified `max |after - unfaulted| = 0` bit-identical in both cases):

### 1. Scheme A (`squares`, Great ring) — stalled shadow plate (`plate-stalled-night-3`, `sNorm 0.325..0.377`)

![Before and after arch render for a stalled shadow-plate repair on a Great ring](./2026-12-11-light-ring-repairs/squares-arch-repair-before-after.png)

### 2. Scheme C (`artificial`, `axis-line`) — dead emitter span (`segment-outage-9-11`, segments 9–11, `deadMask 0x0e00 -> 0x0000`)

![Before and after arch render for a dead axis-line segment repair](./2026-12-11-light-ring-repairs/artificial-arch-repair-before-after.png)

## 16-fault performance budget (`<= 10%` overhead)

Measured on Node 26 (Apple Silicon) using 9-round interleaved ABBA medians at `N = 4,096` ring samples per call with **16 active faults** vs unfaulted baseline (`lightAtInto` / `lightAtBatchInto`):

| Path (`N = 4,096`, 16 active faults) | Unfaulted median | 16-fault median | Delta | Budget (`<= +10%`) |
| --- | ---: | ---: | ---: | :---: |
| `squares` scalar (`CompiledRingFaults`) | `0.3600 ms` | `0.3352 ms` | **`-6.9%`** | PASS |
| `artificial` (`axis-line`) scalar (`CompiledRingFaults`) | `0.5187 ms` | `0.4859 ms` | **`-6.3%`** | PASS |
| `squares` SoA batch (`CompiledRingFaults`) | `0.1538 ms` | `0.1613 ms` | **`+4.9%`** | PASS |
| `artificial` (`axis-line`) SoA batch (`CompiledRingFaults`) | `0.0868 ms` | `0.0953 ms` | **`+9.9%`** | PASS |
| `squares` scalar via raw `LightFaultOptions` (MRU cache) | `0.5222 ms` | `0.5540 ms` | **`+6.1%`** | PASS |

All five paths stay strictly within the `<= 10%` overhead budget (with scalar paths faster than baseline due to uniform-core eclipse/emitter short-circuits).

## Verification

- `pnpm --filter @arcward/light run lint`: PASS (`39` files, `0` errors/warnings).
- `pnpm --filter @arcward/light run typecheck`: PASS.
- `pnpm --filter @arcward/light test`: PASS (`10/10` test files, `59/59` tests in `1.28 s`).
- Full workspace `pnpm install --frozen-lockfile --prefer-offline && pnpm check` (`1e020e0b9`): **`pnpm check passed on 1e020e0b9 in 14 s`** (`19/19` repo checks, `17/17` affected workspace tasks: `@arcward/light` `10/10` / `59/59`, `@arcward/sim`, `@arcward/render`, `@arcward/collector` `46/46` / `339/339` + dry-run build, `@arcward/web` `331/331` / `1,971/1,971` + `vite build`; `@arcward/light` has no `test:browser`). Re-verified on final merged HEAD after merging latest `origin/main`.
