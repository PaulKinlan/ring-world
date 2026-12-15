# 2026-12-15 — `perf(sim/building)`: O(N) Stamped Toroidal Spatial-Hash Shelter Solver & Design 70 `building-kernel.wasm` Pruning (`#6652`, `Refs #5376`)

- **Role:** `[antigravity wave41-builder]`
- **Issue / Refs:** Closes `#6652`, Refs `#5376`
- **Branch:** `antigravity/perf-sim-building-shelter-grid`
- **Design 70 Verdict:** **`ALGO_TS_FIRST` -> `JS_WINS_REVERT`** (`0 B` WASM, `0` linear memory pages, `N_amortize = 1`)

## 1. Root Cause & Design 70 Diagnosis

Profiling `@arcward/sim` via `pnpm --filter @arcward/tool-bench run bench:logic -- --filter "packages/sim"` (`origin/main@5388743aa` / `be2b71c17`) showed `evaluateEnclosedShelterInto` (`building-128`) as the slowest non-`sim-tick` pure-TS/WASM pair in `movement-and-world.bench.ts`:

- `building-128` pure-TS baseline: **`177.00 us` p50** (`p95 = 410.61 us`, IQR `[173.8, 179.7]`)
- `building-128` old WASM (`building-kernel.wasm`, `1,123 B`, `1` permanent `64 KiB` page): **`13.42 us` p50** (`p95 = 15.38 us`, IQR `[13.2, 13.5]`)
- At production capacity `N = 512` (`BUILDING_MAX_PARTS`) and `N = 1,024`, both implementations executed a brute-force **$O(A \cdot N)$** nested loop calling full toroidal `deltaPosS` (two float64 divisions/remainders) on every `(anchor, part)` pair across the ring, reaching `~1.0 ms` TS / `~98 us` WASM at `N = 512` and `~4.0 ms` TS / `~360 us` WASM at `N = 1,024` (with `N > 1,024` falling back to quadratic TS).

Under Design 70 (`docs/design/70-llm-wasm-decision-framework.md`), `building-kernel.wasm` only appeared to win (`13.2x`) because Stage 0 (`ALGO_TS_FIRST`) had been skipped before porting the quadratic loop to WAT. Because `evaluateEnclosedShelterInto` runs intermittently (on build place/remove/rollback/import or once per `600` ticks = `10 s` for patina drift), an exact **$O(N)$ stamped toroidal spatial hash** in pure TypeScript beats both the old pure-TS baseline and the old WASM kernel across all practical build counts while eliminating the `1,123 B` WASM binary and its permanent `64 KiB` linear memory page.

## 2. Changes (`packages/sim/**` only, `CORE_TOUCHED=0`)

- **Added `packages/sim/src/building/shelter-grid.ts`** (`526` LOC):
  - Zero-allocation stamped `2,048`-bucket toroidal 2D spatial hash (`CELL_M = 16.0 m = 2 * BUILDING_SHELTER_RADIUS_M`, exact `0.0625 = 2^-4` inverse, `4` cells per `64 m` tile, `8 m` float-rounding slack so every neighbor within `<= 8 m` lies strictly inside the `3x3` neighborhood).
  - Exact 53-bit `(partCellS, partCellU)` collision filter inside every bucket traversal so hash collisions can never double-count walls/roofs or leak across distant ring tiles.
  - Precomputed 3-column `s`-hash terms hoisted outside the `duCell = -1..1` loop, `0-ULP` fast-path `fastBuildingDeltaPosS` matching `@arcward/core` `deltaPosS`, direct-scan fast path for `N <= 20` or degenerate rings (`cellsAround < 3` / `C < 48 m` / `C > 1e15`), Pass-0 beacon / Pass-1 roof-slate priority, strict `>` unsheltered tie-break, `#2216` corrupt-part isolation, and `3x3`-bounded `enclosed` marking.
- **Updated `packages/sim/src/building/log.ts`**:
  - Wired `evaluateEnclosedShelterInto` directly to `evaluateEnclosedShelterGrid` (`-119` LOC net in `log.ts`).
- **Removed `packages/sim/src/building/wasm/`** (`building-kernel.wat`, `building-kernel.wasm`, `bytes.ts`, `build.ts`, `index.ts`, `wasm.test.ts`):
  - Pruned `-1,123 B` `.wasm`, `-1` permanent `64 KiB` linear memory page (`@arcward/sim` inventory: `24 -> 23` WASMs, `36 -> 35` pages / `2.25 -> 2.19 MiB`).
- **Updated `packages/sim/src/movement-and-world.bench.ts` & `packages/sim/src/sim-tick.bench.ts`**:
  - Updated inventory assertion (`>= 23`) and `building-128` pure-TS benchmark entry; removed `setForceBuildingTsFallback` hook.
- **Added `packages/sim/src/building/shelter-grid.test.ts`**:
  - Differential parity against an independent brute-force `@arcward/core` `deltaPosS` oracle across seam wraps, `GREAT_C`, `SMALL_C`, `bishop`, non-quantized `C` (`12 m` to `1024.5 m`), fractional `ts0`, exact `8.0 m` / `6.5 m` boundaries, deliberate `2,048`-bucket hash collisions, `#2216` corrupt parts, `N = 1,100` (`> 1,024`), `60` seeded randomized fuzz clouds, and Rule-9 `measureBudget` gates for `N = 128, 512, 1024`.

## 3. Benchmarks & Design 70 Measurements

### 3.1 Official `bench:logic` (`movement-and-world.bench.ts`, `building-128`)

| Variant | Before (`origin/main`) | After (`shelter-grid.ts`) | Speedup | IQR Overlap |
| --- | ---: | ---: | ---: | :---: |
| `building-128` vs old Pure-TS | `177.00 us` p50 (`410.61 us` p95, IQR `[173.8, 179.7]`) | **`6.21 us` p50** (`13.44 us` p95, IQR `[6.1, 6.3]`) | **`28.50x`** (`-96.5%`) | `no` |
| `building-128` vs old `building-kernel.wasm` | `13.42 us` p50 (`15.38 us` p95, IQR `[13.2, 13.5]`) | **`6.21 us` p50** (`13.44 us` p95, IQR `[6.1, 6.3]`) | **`2.16x`** (`-53.7%`) | `no` |

### 3.2 12-Round Interleaved `ABBAABBA` Scaling Sweep (GREAT_RING, Sparse & Dense Villages)

| Workload | Old TS p50 | Old WASM p50 (`q1`) | New TS p50 (`q3`, p95) | Speedup vs TS | Speedup vs WASM | Paired Wins | IQR Disjoint |
| --- | ---: | ---: | ---: | ---: | ---: | :---: | :---: |
| `sparse N=64` | `16.66 us` | `3.02 us` (`3.00`) | **`1.64 us`** (`1.66`, `1.73`) | **`10.15x`** | **`1.84x`** | `12/12` | `yes` |
| `dense-village N=64` | `18.47 us` | `3.58 us` (`3.57`) | **`2.35 us`** (`2.36`, `4.10`) | **`7.87x`** | **`1.53x`** | `11/12` | `yes` |
| `sparse N=128` | `60.63 us` | `8.60 us` (`8.49`) | **`3.37 us`** (`3.40`, `3.48`) | **`18.01x`** | **`2.56x`** | `12/12` | `yes` |
| `dense-village N=128` | `69.32 us` | `9.92 us` (`9.83`) | **`4.51 us`** (`4.71`, `4.88`) | **`15.37x`** | **`2.20x`** | `12/12` | `yes` |
| `sparse N=512` | `974.31 us` | `93.84 us` (`93.01`) | **`14.66 us`** (`14.90`, `18.59`) | **`66.45x`** | **`6.40x`** | `12/12` | `yes` |
| `dense-village N=512` | `1010.84 us` | `97.75 us` (`96.75`) | **`18.67 us`** (`19.06`, `19.34`) | **`54.13x`** | **`5.23x`** | `12/12` | `yes` |
| `sparse N=1024` | `3851.55 us` | `345.83 us` (`342.37`) | **`30.77 us`** (`31.10`, `34.26`) | **`125.16x`** | **`11.24x`** | `12/12` | `yes` |
| `dense-village N=1024` | `3972.52 us` | `360.36 us` (`356.10`) | **`38.50 us`** (`38.79`, `40.35`) | **`103.19x`** | **`9.36x`** | `12/12` | `yes` |

### 3.3 Design 70 Lifecycle Accounting

- **Raw WASM delta:** `-1,123 B` (`building-kernel.wasm` deleted)
- **Resident linear memory delta:** `-64 KiB` (`1` page released; `@arcward/sim` `36 -> 35` pages, `2.25 -> 2.19 MiB`)
- **Cold decode + compile + instantiate saved:** `-0.023 ms` (`N_amortize = 1`, zero warmup/compile cliff, full tree-shaking)
- **Relaxed SIMD opcodes (`0xfd 0x100..0x114`):** `0`

## 4. Verification

- `pnpm exec biome check` on all changed files: **PASS (0 errors, 0 warnings)**
- `ARCWARD_NODE_ONLY=1 pnpm --filter @arcward/sim exec vitest run src/building/`: **PASS (`3/3` files, `15/15` tests: `building.test.ts` `8/8`, `enclosure.test.ts` `3/3`, `shelter-grid.test.ts` `4/4`)**
- `bench:logic -- --filter "packages/sim/src/movement-and-world.bench.ts"`: **PASS (`1/1` suite, `30` tasks, `14` pairs, `0` parity failures; `23/23` WASM inventory green)**
- Stage-1 off-GPU check (`CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none`, `0` Chromium): **`pnpm check passed on 209972434 in 85 s`** (`24/24` repo checks in `5.8 s`, `11/11` affected tasks: `@arcward/sim:test:node` `120 passed | 1 skipped (121)` / `922 passed | 1 skipped (923)`, `@arcward/collector:test:node` `87/87` / `628/628`, `@arcward/web:test:node` `474/474` / `2,893/2,893`, `bundle-budget: passed`).
- Stage-2 full check on merged code commit `9385b0ba8` (`origin/main@9a8670a5c`, `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict`): **`pnpm check passed on 9385b0ba8 in 63 s`** (`24/24` repo checks in `4.3 s`, `11/11` affected tasks in `54.0 s`: `@arcward/sim:test:node` `120 passed | 1 skipped (121)` / `922 passed | 1 skipped (923)`, `@arcward/collector:test:node` `87/87` / `628/628`, `@arcward/web:test:node` `474/474` / `2,893/2,893`, `bundle-budget: passed`; `@arcward/sim:test:browser` `1/1` file / `3/3` tests in `3.50 s`, `0` reruns).
