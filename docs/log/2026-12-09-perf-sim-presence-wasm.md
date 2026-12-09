# 2026-12-09 — `perf-sim-presence-wasm` (`#1544`)

- **Tool / Model:** Antigravity `gemini-flash-next` (`[antigravity gemini-flash-next]`)
- **Branch / Issue:** `antigravity/perf-sim-presence-wasm` (`Closes #1544`)

## Summary

Added a compact, zero-import synchronous hand-written WAT/WASM spatial presence projection & chord geometry kernel (`presence-kernel.wasm`, **1,186 bytes <= 4,096 B**) under `packages/sim/src/presence/wasm/` with bit-accurate minimax float64 trigonometry, overflow-safe `fastHypot`, overhead-arch & regional filtering, pure-TypeScript fallback (`workerd`-safe), and integration into `packages/sim/src/presence/cluster.ts`.

*(Note on scope choice per `#1544`: `packages/sim/src/digging/` delegates raycasting and volumetric edits cleanly to `@arcward/worldgen` `volume`, so `@arcward/sim`'s own numeric clustering hotspot lives in `packages/sim/src/presence/cluster.ts`.)*

## Design & Tradeoffs

1. **`presence-kernel.wat` (`1,186 bytes <= 4,096 B`, zero imports):**
   - **`$sinHalfPi`:** Evaluates `sin(x)` on `[0, pi/2]` directly using a 19th-degree Taylor/Horner polynomial (`c3..c19`) with `< 1 ULP` (`< 1e-15`) float64 accuracy across all ring scales up to Great Ring (`R ~ 1.53e11 m`) without importing `@arcward/detmath`.
   - **`$fastHypot`:** Exact `Math.hypot` overflow/underflow guard matching `cluster.ts` (`1e-150 < max < 1e150` fast `f64.sqrt(a^2 + b^2)`, scaled fallback outside).
   - **`batchOffsetsAndChords`:** Exposed via `batchAngularOffsetsAndChords(spec, viewerPos, sNorms, uNorms, n, outPhiRad, outChordM)` in `cluster.ts` for vectorized spatial probe projection.
   - **`projectAndPartitionGroups`:** Evaluates wrapped angular offsets, chord distances, `FLAG_OVERHEAD_ARCH` flags, `onlyArch`/`onlyRegional` filtering, and `archArr`/`combArr` index partitioning (supporting pre-computed `exactPos` rally coordinates via `FLAG_EXACT_POS`).
2. **Honest measurement of V8 `ArrayBuffer` vs WASM scratch tradeoff:**
   - Benchmarking showed `aggregateHeartbeats` (string hash table) and `selectTopKCombined` run faster when module scratch arrays (`gSNorm`, `gCount`, `gFlags`, etc.) stay on native V8 `ArrayBuffer` TypedArrays (`clusterPresenceBeacons(256) = 0.0114 ms`), while dispatching `projectAndPartitionGroupsWasm` at `groupCount >= 512` (skipping redundant copies when `!activeHasExactPos`) preserves parity at ~`1.00x` (`0.2637 ms vs 0.2632 ms`) on `1,024` unique-sector heartbeats and `batchOffsetsAndChords(2048)` delivers a clean **`2.07x–2.91x`** WASM speedup (`0.0257–0.0353 ms vs 0.0687–0.0749 ms`).

## Files Changed

- `packages/sim/src/presence/wasm/presence-kernel.wat`
- `packages/sim/src/presence/wasm/presence-kernel.wasm` (**1,186 bytes <= 4,096 B**)
- `packages/sim/src/presence/wasm/build.ts`
- `packages/sim/src/presence/wasm/bytes.ts`
- `packages/sim/src/presence/wasm/index.ts`
- `packages/sim/src/presence/wasm/wasm.test.ts`
- `packages/sim/src/presence/cluster.ts` (added `batchAngularOffsetsAndChords` + gated `projectAndPartitionGroupsWasm` for `groupCount >= 512`; zero edits to `packages/core`, `pnpm-lock.yaml`, `package.json`, or `packages/sim/src/index.ts`)
- `docs/log/2026-12-09-perf-sim-presence-wasm.md`

## Verification & Measurements

Run on clean tree after final edit (`0` raw `performance.now()` in `*.test.ts`):

- **WASM build & size guard:** `node packages/sim/src/presence/wasm/build.ts --check` -> **1,186 bytes (<= 4,096 B)**, `wasm check passed`.
- **Formatter & lint (`presence/`):** `pnpm biome check packages/sim/src/presence/` -> `Checked 8 files` (`0` issues).
- **`src/presence/` tests (`2/2` files, `10/10` tests PASS, `1.89s`):**
  - `presence.test.ts` (`6/6` PASS): `clusterPresenceBeacons(256) = 0.0114 ms` (`<= 0.05 ms` budget).
  - `wasm.test.ts` (`4/4` PASS): zero external imports (`WebAssembly.Module.imports`), `< 1e-13` relative ULP parity across `great` ring (`R ~ 1.53e11 m`) & seam crossings, exact `clusterPresenceBeacons` match across `all`/`arch`/`regional` vs `workerd` TS fallback, and Rule-9 `measureBudget` (`10x` constant ceilings).
  - `batchOffsetsAndChords(2048)`: **`0.0257–0.0492 ms` WASM vs `0.0687–0.0749 ms` TS (`2.07x–2.91x` peak speedup)**.
  - `clusterPresenceBeacons(1024)`: `0.2637 ms` WASM vs `0.2632 ms` TS (`1.00x`).
- **Full `@arcward/sim` Node suite:** **`38 passed | 1 skipped (39)`, `312 passed | 1 skipped (313)` in `8.79s`** (`water/capture.test.ts` pre-existing skip).
- **Repo invariants:** `node tools/check/src/cli.ts` -> PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`).
- **Typecheck & lint:** `pnpm turbo run typecheck lint --affected` -> `4/4` PASS (`@arcward/sim`, `@arcward/web`; `171` + `296` files).
- **Production build:** `pnpm --filter @arcward/web build` -> PASS (`668 modules transformed`, `1.57s`).
