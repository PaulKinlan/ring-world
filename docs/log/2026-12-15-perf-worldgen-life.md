# 2026-12-15 — `perf(worldgen/life)`: `f64x2` SIMD `pass2-noise-v2` Batch Kernel & `i32x4` Pass-1 Accept Scan (`#6666`, `Refs #5376`)

- **Role:** `[antigravity wave41-builder]`
- **Issue / Refs:** Closes `#6666`, Refs `#5376`
- **Branch:** `antigravity/perf-worldgen-life`
- **Design 70 Verdict:** **`WAT_KEEP` (Fixed-Width `v128` SIMD, `0` Relaxed SIMD)**

## 1. Baseline Diagnosis (`origin/main@f43a9092b`)

- Official `bench:logic -- --filter packages/worldgen/src/life/life.bench.ts`:
  - `placePlants-L2` (V1): `4.39 ms` pure-TS vs `257.38 us` WASM (`17.04x`)
  - `growTree`: `564.15 us` pure-TS vs `226.38 us` WASM (`2.49x`)
- Live-production default `terrainVersion: 2` (`#5950`) plant-placement timings (`placePlants`, 256 m tile):
  - `SMALL_V2` bench tile (`count=104`, `p1Surv=334`): **`4,157.9 us`** (`4.16 ms`) vs `283.6 us` on `SMALL_V1` (**`14.7x` slower**)
  - `verdant-arch V2 (0,0)` (`count=770`, `p1Surv=836`): **`12,286.0 us`** (`12.29 ms`)
  - `verdant-arch V2 (1,0)` (`count=603`, `p1Surv=651`): **`9,584.2 us`** (`9.58 ms`)
  - `gudu-lilro V2 (12,-1)` (`count=314`, `p1Surv=1051`): **`12,861.2 us`** (`12.86 ms`)
  - `SMALL_V2 dense (33,0)` (`count=454`, `p1Surv=1099`): **`14,017.0 us`** (`14.02 ms`) vs `1,014.6 us` on `SMALL_V1` (**`13.8x` slower**)
- Pass-1 scan (`placement-pass1.wat`, `3,083 B`, scalar): `104.4 us` (`37%` of `SMALL_V1` `placePlants-L2`).

## 2. Implementation & Results

(In progress — measurements and check receipts will be recorded upon completion.)
