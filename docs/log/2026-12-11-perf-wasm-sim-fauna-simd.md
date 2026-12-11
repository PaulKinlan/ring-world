# 2026-12-11 — Full-Pipeline 2-Wide `f64x2` SIMD WAT/WASM Kernel for `sim/fauna`

**Tool / model:** Antigravity (`render-taa` swarm worker)
**Branch:** `antigravity/perf-wasm-sim-hot-loop`
**Related:** `Refs #736`

## 1. Profiling Audit Across `packages/sim/src/` and `packages/light/src/`

Before choosing a kernel target, every numeric loop in `packages/sim/src/` (strictly outside `field-notes/`, `core/`, `player/`, `fly/`, and `craft/`) and `packages/light/src/` was audited:

- **Existing `.wat` coverage:** 26 `.wat` kernels already exist across `sim` (`artifacts`, `atlas`, `autopilot`, `building`, `core`, `coriolis-hops`, `craft`, `echo-stones`, `ecology`, `fauna`, `hydro-skimmer`, `maneuvers`, `player`, `presence`, `replay`, `rim-ascender`, `soaring`, `survival`, `system-space`, `thermals`, `transit`, `water`, `weather-terminator`) and `light` (`light-kernel.wat`).
- **Remaining pure-TS modules:**
  - `packages/sim/src/cairns/`: `4.61 µs/tick` (tiny, not a hot loop).
  - `packages/sim/src/markings/`: `0.031 µs/tick`.
  - `packages/sim/src/cylinder-physics/`: O(1) scalar formulas.
  - `packages/sim/src/upcoming/`: on-demand query (not per-tick).
  - `packages/sim/src/agent-api/`: debug inspection API (not in 60 Hz sim tick).
  - `packages/light/src/cylinder-sources/`: unused in sim/render hot ticks.
- **#1 Per-Tick 60 Hz Hotspot — `packages/sim/src/fauna/`** (enabled by default on bare `/` desktop High via `WORLD_OBJECTS_DEFAULT_FLAGS`):
  - On `main`, `stepFauna` measured `0.3446 ms/tick` (`fauna.test.ts`), and `stepCreaturesInPlace(192)` measured `229.8 µs/tick` vs `360.6 µs/tick` pure TS (`1.57×`) in `wasm.test.ts`.
  - Profiling showed `89%` (`~204 µs/tick`) of `stepCreaturesInPlace` still ran in a 154-line post-WASM TypeScript loop performing velocity blending, `writeNormalizedTileS` (`floorMod` × 576/tick), `±maxU` reflection, staggered 1-in-3 ground-cache staleness scans, vertical conformance for all 5 body plans (`grazer`, `burrower`, `shoaler`, `glider`, `construct`), `Math.atan2` yaw, and `gaitPhase` wrap.
  - Meanwhile the legacy `2,518 B` `fauna-kernel.wat` chased scalar linked-list pointers (`gridHead`/`gridNext`) and loaded `bufSpeciesId` before short-circuiting out-of-range neighbors.

## 2. What Changed

1. **`packages/sim/src/fauna/det-trig.ts`** (new):
   - Pure IEEE-754 deterministic `faunaSin`, `faunaCos`, and `faunaAtan2` shared bit-for-bit (`0-ULP`) between pure-TS fallback and `fauna-kernel.wat`.
   - Uses Cody-Waite quadrant reduction (`Math.floor(x * INV_PIO2 + 0.5)` matching WASM `f64.floor`), 4-term fdlibm `sin`/`cos` polynomials (`|err| < 1.8e-9` for `sin`, `< 1.2e-10` for `cos`), and a 6-term Chebyshev minimax `atan` polynomial on `|t| <= tan(π/8)` (`|err| < 3.4e-11`, `> 3,500×` tighter than `f32`).
2. **`packages/sim/src/fauna/wasm/fauna-kernel.wat`** (upgraded to **`4,085 B <= 4,096 B`**, **`0` imports**, static 1-page memory ending at **`27,938 B / 65,536 B`**, `0 memory.grow`):
   - **Pass 1 (Contiguous Counting-Sort Spatial Hash):** Fast-path `$delta_pos_s` skips `f64.div` whenever `|dt| < tiles` and `|d| < C`; tallies `bucketCount[256]`, builds exclusive prefix sums into `bucketStart[257]` while overwriting `bucketCount` in place as a cursor, and scatters backward so forward linear scan visits every bucket in **exact descending `i` order**, preserving strict **0-ULP** floating-point summation parity with the TS `gridHead`/`gridNext` linked list.
   - **Pass 2 (`steer` export — Disjoint 2-Wide `f64x2` SIMD):**
     - Processes 2 contiguous neighbors per iteration via `v128.load align=8` (`flatRelS`, `flatRelU`, `flatSpId64`) with zero-shift `$kOff8 += 16` addressing and `v128.any_true` single-instruction fast skip.
     - Separates rare separation (`< sepRadiusSq`, ~3% of chunks; `d2 > 1e-5` automatically excludes self) from disjoint same-species flocking (`< 1024 && sp == mySpId`, ~15% of chunks; direct `i64x2.extract_lane` with zero `bitmask` overhead and zero memory reloads).
     - Integrates velocity (including `curSpd <= 1e-4` standing-still `$det_trig` path), toroidal `ts0`/`s` carry normalization, `±maxU` bounce, deterministic `$det_atan2` yaw, and staggered 1-in-3 ground-cache staleness scan with compact `dirtyGroundIdx[dirtyCount]` emission (`0` JS ground iterations when `ground === null`).
   - **Pass 3 (`post` export):** Vertical conformance across all 5 body plans (`grazer`, `burrower`, `shoaler`, `glider`, `construct`) and `gaitPhase` wrap (`~0.7–1.0 µs/tick` for 192 creatures).
3. **`packages/sim/src/fauna/wasm/index.ts`**:
   - Replaced `atob` with a pure-TS `atob`/`Buffer`-free Base64 LUT decoder safe in browsers, Workers, Node, and `workerd`.
   - Added cached `spShoulderH`, zero-alloc `subarray(0, n)` slice views (`ensureSliceViews`) for `n < 192` tail preservation, `setFaunaWasmDisabledForTest(disabled)` test hook, and `stepFull(...)` orchestrating `steer` → compact `dirtyGroundIdx` ground queries → `post`.
4. **`packages/sim/src/fauna/steering.ts`**:
   - Delegates full creature update to `kernel.stepFull(...)` when WASM is available while retaining the full bit-exact pure-TS fallback (`stepCreaturesInPlaceTs`) aligned to `f32` `cacheGroundH` storage and `det-trig.ts`.
5. **`packages/sim/src/fauna/wasm/wasm.test.ts`**:
   - Upgraded to raw IEEE-754 byte-for-byte (`0` byte diffs across all 14 creature + ground-cache buffers) `0-ULP` differential parity tests covering `ground = null`, live `Ground` with periodic `NaN` returns, all 5 body plans, `curSpd <= 1e-4`, `n = 65 < 192` partial tail sentinel preservation, `±maxU` bounce, `ts0` seam carry wrap, `setFaunaWasmDisabledForTest` fallback parity, `det-trig.ts` accuracy/edge guards, `atob`/`Buffer`-free decoder check, and Rule-9 `measureBudget`.

## 3. Measurements

### 3.1 Binary & Memory Budget
- `fauna-kernel.wasm`: **`4,085 B`** (`<= 4,096 B`), `0` imports, `WebAssembly.validate === true`, `node packages/sim/src/fauna/wasm/build.ts --check` PASS.
- Static linear memory: `(memory (export "mem") 1 1)` = 1 static 64 KiB page (`27,938 B` used, `0 memory.grow`).

### 3.2 Interleaved 4-Way Warmed ABBA Benchmark (192 creatures, 1,000 warmup ticks, 10 × 800-tick interleaved reps, Apple Silicon Node 25.3.0)

| Regime (192 creatures) | `main` WASM (`µs/tick`) | `main` TS (`µs/tick`) | New SIMD WASM (`µs/tick`) | New TS (`µs/tick`) | vs `main` WASM | vs `main` TS | vs New TS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Dense flocks (`1×`), `ground = synth` | `200.4` | `273.4` | **`75.2`** | `252.8` | **`2.67×`** | **`3.64×`** | **`3.36×`** |
| Dense flocks (`1×`), `ground = null` | `67.7` | `79.3` | **`42.1`** | `85.2` | **`1.61×`** | **`1.88×`** | **`2.02×`** |
| Spread flocks (`3×`), `ground = null` | `24.4` | `47.9` | **`20.9`** | `36.7` | **`1.16×`** | **`2.29×`** | **`1.75×`** |
| Spread flocks (`3×`), `ground = synth` | `25.1` | `34.4` | **`21.7`** | `33.6` | **`1.16×`** | **`1.58×`** | **`1.55×`** |

### 3.3 Suite `measureBudget` Results (5× repeats via `vitest run --project node --repeats 4`)
- `src/fauna/wasm/wasm.test.ts` (`stepCreatures(192)` real catalog): **`0.0278–0.0443 ms/tick`** vs TS `0.0984–0.1067 ms/tick` (**`2.23×–3.84×`** vs TS; down from `0.2298 ms/tick` on `main` = **`5.2×–8.3×`** vs `main`!).
- `src/fauna/fauna.test.ts` (full `stepFauna`, 118 creatures + real procedural `defaultGround`): **`0.1174–0.1867 ms/tick`** (down from `0.3446 ms/tick` on `main`, real budget `0.40 ms`).
- `src/fauna/migration.test.ts` (full `stepFauna` + ecology + terminator weather, 192 creatures): **`0.0552–0.0692 ms/tick`** (real budget `0.40 ms`).
- `0` raw IEEE-754 byte diffs across all 14 buffers on every test case.

## 4. Verification
- `node packages/sim/src/fauna/wasm/build.ts --check`: PASS (`4,085 B <= 4,096 B`).
- `5×` repeats (`--repeats 4`): `4/4` files / `26/26` tests PASS (`2.14 s`).
- Off-GPU `pnpm check --browser=none --no-shared-browser` + final full uncached Chromium `[chromium-slot]` `pnpm check`: recorded below after merge of latest `origin/main`.
