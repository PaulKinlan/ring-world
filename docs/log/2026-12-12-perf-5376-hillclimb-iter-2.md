# 2026-12-12 — Track B CPU Hill-Climbing Iteration #2 (`#5376` / `stepFauna`)

- **Issue:** `Refs #5376` (Design 64 Auto-Research Hill-Climbing Loop, Track B CPU Iteration #2)
- **Branch:** `antigravity/perf-5376-hillclimb-iter-2`
- **Author:** `[antigravity hydrogen-l-tf-high]` (`light`)
- **Scope:** Strictly inside `packages/sim/src/fauna/**` + this log (`0` edits to `worldgen`, `render`, `web`, `collector`, `tools/bench`, or `tools/models`).

## 1. Whole-Sim Profile & `wat-vs-ts` Candidate Ranking

Profiled all 23 auto-discovered `@arcward/sim` systems across `600` active flight ticks on `presets.great` (`?flags=fauna,ecology,thermals,transit,terminator-weather`) with real `@arcward/worldgen` terrain (`defaultGroundForRing`):

| Subsystem | `600` ticks (`ms`) | `µs/tick` | Share of Top 10 | `wat-vs-ts` Verdict |
| --- | --- | --- | --- | --- |
| **`fauna` (`stepFauna`)** | **`60.52 ms`** | **`100.87 µs`** | **89.0%** | **`ALGO_TS_FIRST`** (`ROI=4`, calls `ground.heightAt` inside loop) |
| `ecology` | `3.32 ms` | `5.53 µs` | 4.9% | `SKIP` (`ROI=15`, `< 0.25 ms` path) |
| `weather-terminator` | `1.48 ms` | `2.47 µs` | 2.2% | `SKIP` (`ROI=13`, `< 0.25 ms` path) |
| `fly` | `0.77 ms` | `1.28 µs` | 1.1% | — |
| `transit` | `0.54 ms` | `0.91 µs` | 0.8% | — |
| `craft` / `water` / `thermals` / `survival` / `atlas` | `0.23–0.33 ms` | `0.38–0.55 µs` | ~2.0% | `SKIP` |

### Root Causes Found Inside `packages/sim/src/fauna/`

1. **Player-Relative Ground Cache Bug (`steering.ts` & `fauna-kernel.wat`):** `cacheLastS[i]` and `cacheLastU[i]` stored player-relative `(relS, relU)` instead of creature world coordinates `(nextS, nextU)`. Whenever the player flew at `>= 72 m/s`, `|relS - cacheLastS[i]| > 1.2` invalidated every creature's terrain height cache on every tick (`184.2` `ground.heightAt` calls/tick at `150 m/s`, `117.6/t` at `60 m/s`), even when ground creatures barely moved. Combined with unconditional `(i + tickSeq) % 3 === 0` re-probing (`64/t` stationary), `ground.heightAt` (`~1.6 µs/call`) accounted for `70–145 µs/tick`.
2. **Duplicate Spawn Probe + Cell-Boundary Wipe (`state.ts`):** `materializeAndCull` probed `activeGround.heightAt` when spawning each creature and immediately discarded the sample with `hasGround[slot] = 0`, forcing a duplicate probe inside `stepCreaturesInPlace` on the same tick. Additionally, crossing a `FAUNA_CELL_SIZE_M` boundary wiped all `72` herds and `192` creatures (`rt.herds.count = 0; rt.creatures.count = 0`), causing `~380–450 µs` frame spikes (`> 0.40 ms` fauna budget).

## 2. Interleaved `ABBAABBA` Hill-Climbing Ledger

Harness: `2 × ABBAABBA` (`8` baseline + `8` candidate samples, `480` ticks/sample after `60`-tick warmup) on `presets.great` + `defaultGroundForRing`, evaluated via `evaluateHillClimbGate` (`tools/bench/src/auto-research/hillclimb.ts`, `requireNonOverlappingIqr: true`) and differential `0-ULP` WASM vs TS IEEE-754 byte parity (`expectBuffersBitExact`).

| Step | Hypothesis | Outcome | `moving-60mps` Median (`maxTick`) | `moving-150mps` Median (`maxTick`) | `stationary-0mps` Median (`maxTick`) | Parity & Gate |
| --- | --- | --- | --- | --- | --- | --- |
| `H0` | Baseline A-vs-A noise calibration | `CALIB` | `136.50` vs `135.52 µs` (`-0.7%`) | `181.84` vs `181.95 µs` (`+0.1%`) | `93.71` vs `93.78 µs` (`+0.1%`) | `iqrNonOverlapping=false` |
| **`H1`** | World-space creature `(nextS, nextU)` ground cache (`1.2 m`) + drop `%3`/`flee` re-probes + seed spawn `groundCache` | **`KEEP`** | `135.22 -> 55.00 µs` (**`-59.3%`**, `424.3 -> 306.9 µs`) | `183.05 -> 59.26 µs` (**`-67.6%`**, `404.9 -> 279.5 µs`) | `93.45 -> 51.56 µs` (**`-44.8%`**, `133.7 -> 75.8 µs`) | `0-ULP` WASM===TS, `8/8` wins, zero IQR overlap |
| **`H2`** | Incremental 3×3 cell herd streaming + single-pass `materializeAndCullWindow` (`local-window.ts`, cumulative vs `main`) | **`KEEP`** | `137.10 -> 47.73 µs` (**`-65.2%`**, `444.6 -> 188.3 µs`) | `183.05 -> 51.42 µs` (**`-71.9%`**, `407.7 -> 128.1 µs`) | `95.29 -> 50.43 µs` (**`-47.1%`**, `169.8 -> 77.2 µs`) | `0-ULP` WASM===TS, `8/8` wins, zero IQR overlap |
| `H3a` | Manual inlining of `fastDeltaPosS` inside `materializeAndCullWindow` (vs `H2`) | **`REVERT-NEUTRAL`** | `50.32 -> 49.28 µs` (`-2.1%`, overlapping IQR) | `53.64 -> 53.82 µs` (`+0.3%`) | `50.82 -> 50.65 µs` (`-0.3%`) | Rejected by `ABBAABBA` gate (V8 already inlines) |
| `H3b` | Relax `glider` ground displacement threshold to `2.4 m` (`1.2 m` surface, vs `H2`) | **`REVERT-PARITY`** | `46.07 -> 41.08 µs` (`-10.8%`) | `51.48 -> 47.14 µs` (`-8.4%`) | `48.23 -> 43.09 µs` (`-10.7%`) | Rejected: `1,200`-tick `tuned` check showed `minGliderAgl = 14.85 m < 15.0 m` |
| **`Final`** | **`H1 + H2` tightened to uniform `0.8 m` (`$C08`) world-space threshold (vs `origin/main`)** | **`KEEP`** | **`134.93 -> 54.76 µs`** (**`-59.4%`**, `Q1=53.94 / Q3=58.16`, `maxTick 419.6 -> 172.8 µs`, `heightAt 117.6 -> 23.3/t`) | **`181.18 -> 60.77 µs`** (**`-66.5%`**, `Q1=59.89 / Q3=61.17`, `maxTick 449.2 -> 150.6 µs`, `heightAt 184.2 -> 25.5/t`) | **`91.82 -> 55.58 µs`** (**`-39.5%`**, `Q1=55.36 / Q3=56.18`, `maxTick 128.2 -> 86.2 µs`, `heightAt 76.1 -> 26.6/t`) | **`0-ULP` WASM===TS (`0` diffs), `8/8` wins across all 3 scenarios, zero IQR overlap** |

## 3. Code Changes & Guardrails

- [`packages/sim/src/fauna/steering.ts`](../../packages/sim/src/fauna/steering.ts) (`638` LOC `<= 640`): switched ground cache comparison and storage to wrap-safe world-space `(nextS, nextU)` with `0.8 m` threshold (`Math.min(rawCacheDs, TILE_BASE_M - rawCacheDs) + cacheDu > 0.8`).
- [`packages/sim/src/fauna/wasm/fauna-kernel.wat`](../../packages/sim/src/fauna/wasm/fauna-kernel.wat), `fauna-kernel.wasm`, `bytes.ts`: mirrored world-space `(bufS, nextU)` ground check with `(global.get $C08)` (`0.8 m`) in lockstep; binary size **`4,086 B` (`<= 4,096 B` cap, `0` imports)**.
- [`packages/sim/src/fauna/local-window.ts`](../../packages/sim/src/fauna/local-window.ts) (`411` LOC `<= 600`) & [`packages/sim/src/fauna/state.ts`](../../packages/sim/src/fauna/state.ts) (`1,314` LOC, reduced from `1,539`): incremental 3×3 cell herd retention across spatial cell boundaries, single-pass herd materialization/culling, and spawn-height `groundCache` seeding.
- Added regression tests in [`packages/sim/src/fauna/wasm/wasm.test.ts`](../../packages/sim/src/fauna/wasm/wasm.test.ts) (150 m/s moving-player ground cache invariance + `0-ULP` WASM/TS parity) and [`packages/sim/src/fauna/fauna.test.ts`](../../packages/sim/src/fauna/fauna.test.ts) (incremental cell-boundary herd/scatter retention).

## 4. Verification

- `node packages/sim/src/fauna/wasm/build.ts --check` -> `fauna-kernel.wasm: 4086 bytes (<= 4096)`, match verified.
- `pnpm --filter @arcward/sim exec vitest run src/fauna/` -> `5` files, `34/34` tests passed (`[sim-fauna-wasm] stepCreatures(192): wasm=0.0306 ms/tick vs ts=0.1027 ms/tick (3.35x)`).
- Full repo strict check (`TURBO_FORCE=true pnpm check ...`) recorded after `origin/main` sync.
