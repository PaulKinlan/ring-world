# 2026-12-12 — Track B Auto-Research CPU Hill-Climbing Iter #3 (`Refs #5376`)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
- **Branch:** `antigravity/perf-5376-hillclimb-iter-3` (off `origin/main` `3944e1347`)
- **Design / Refs:** `docs/design/64-perf-dashboard-and-hill-climbing.md`, `Refs #5376`
- **Scope:** Strictly inside `packages/worldgen/src/terrain/` (`ground.ts`, `ground-sweep-cache.ts`, `ground-sweep-cache.test.ts`, `wasm/scalar-kernel.wat`, `wasm/scalar-kernel.wasm`, `wasm/bytes.ts`) + this log (`100%` disjoint from `water/carve/**` in `PR #5524`).

## 1. Hotspot Profile (`@arcward/worldgen` on `amber-reach`, `presets.tuned`)

Profiling pure-CPU `@arcward/worldgen` entry points outside `water/carve/` identified `ground.sweepCapsule(...)` as the highest-frequency per-frame hotspot affecting the `sim <= 2.0 ms/frame` ceiling (called multiple times every frame by `packages/sim/src/player/capsule.ts`, `craft/step.ts`, `water/controller.ts`, and `thermals/glide.ts`):

- `generateTile L0` (32x): `0.51 ms/call` (`<= 4.0 ms` budget, already WASM-accelerated)
- `placePlants L2` (64x): `1.56 ms/call` (`pass2-batch` WASM SIMD; remaining ~30% `carveInSet` already targeted by `PR #5524`)
- **`ground.sweepCapsule` baseline:**
  - Vertical hit (`ds=0, du=0`, 500x): **`298.47 us/sweep`**
  - Angled hit (`ds=0.15, du=0.05`, 500x): **`435.88 us/sweep`** (`~170.8` height probes/sweep; Inspector CPU profile: `48%` `scalar-kernel.wasm` re-hashing `$octSample` + `38%` `carveInSet` + `14%` JS wrapper/normalisation)
  - Walk tangent (500x): **`30.40 us/sweep`**

## 2. Hill-Climbing Hypotheses & `ABBAABBA` Results

All measurements below ran under Design 64 **`ABBAABBA`** (`8` paired blocks, warmup `3` rounds) comparing exact `origin/main` (`3944e1347`) `ground.ts` + `scalar-kernel.wasm` against our candidates, enforcing **`2,400/2,400` sweeps `0-ULP` (`Object.is`) bit-exact parity** across all 5 ring presets (`great`, `orbital`, `small`, `tuned`, `bishop`), pristine & wrecked, `s=0/64` wrap seams, and rim walls.

| Hypothesis | Scope & Mechanism | Baseline Median | Candidate Median | Delta / Speedup | IQR Non-Overlap | Paired Wins | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `H-vert` (`H1+H2`) | 2-way `O(1)` gen-tagged `(ts0,s,u)` probe cache + per-sweep `gatherRegion` + octave grad cache (200x) | `38.622 ms` | **`7.509 ms`** | **`-80.6%` (`5.14x`)** | `true` (`[38.48,38.82]` vs `[7.48,7.56]`) | `4/4` | **`keep`** |
| `H-angled` (`H1+H2`) | Same, 200x angled terrain hits | `60.935 ms` | **`48.681 ms`** | **`-20.1%` (`1.25x`)** | `true` (`[60.82,61.12]` vs `[48.43,48.91]`) | `4/4` | **`keep`** |
| `H-frame` (`H1+H2`) | Mixed per-frame workload (200x: 2 vert + 1 angled + 2 walk) | `205.135 ms` | **`78.884 ms`** | **`-61.5%` (`2.60x`)** | `true` (`[176.05,244.33]` vs `[77.38,79.97]`) | `4/4` | **`keep`** |
| `H-scalar-local` (`H2`) | `scalar-kernel.wat` 36-slot `(fxI,x1I,fyI,y1I)` grad-index cache (50k local probes vs baseline WASM) | `17.051 ms` | **`8.181 ms`** | **`-52.0%` (`2.08x`)** | `true` (`[16.72,17.36]` vs `[8.04,8.35]`) | `4/4` | **`keep`** |
| `H3` (rejected) | Candidate idea: skip `refineUphillContact` during bisection | — | — | breaks `0-ULP` parity | — | — | **`revert-parity` (not implemented)** |

### `wat-vs-ts` Scoring (`evalBaseHeightScalarWasm`)

- `scalar-kernel.wasm` binary size: **`3,508 B` `<= 4,096 B`** (`3,329 B -> 3,508 B`, `+179 B`; preserves existing `2` `env.dsin/dcos` `@arcward/detmath` direct WASM imports and `evalBaseHeightNormalisedTs` fallback).
- `ABBAABBA` `pureTsMs` (`evalBaseHeightNormalisedTs` 10k local stencil) = `27.637 ms` vs `wasmMs` = `1.575 ms` (**`17.55x` speedup**, `0-ULP` `Object.is` bit-exact).

## 3. Verification

- `node packages/worldgen/src/terrain/wasm/build.ts --check`: `terrain-kernel.wasm: 3908 B`, `scalar-kernel.wasm: 3508 B <= 4096 B`.
- `ground-sweep-cache.test.ts` + `wasm-scalar.test.ts` + `ground.test.ts` + `guards.test.ts` (`0-ULP` across all 5 presets).
- Full uncached `TURBO_FORCE=true pnpm check --strict` recorded on the PR.
