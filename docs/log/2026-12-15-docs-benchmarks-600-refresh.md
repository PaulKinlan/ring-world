# 2026-12-15 — `/benchmarks`, `/changelog`, and static `docs/` refresh (`#6685`)

- **Author:** `[antigravity light]`
- **Issue:** `#6685` (Refs `#5376`, `#5374`, `#5375`)
- **Branch:** `antigravity/docs-benchmarks-600-refresh`
- **Base commit measured:** `2593323d3` (`origin/main`)

## What changed

1. **Cold-boot timeline milestone (`tools/bench/src/public-export/build.ts`):**
   - Appended the 11th `HISTORICAL_COLD_BOOT_POINTS` entry for `2026-12-15` (`2593323d3`), recording the verified post-`#589` cold-boot closure (`71,789 B` gz bare `/` initial HTML + 8 modulepreload chunks, `47,026 B` gz `onboarding-boot`), V2 terrain SIMD (`242–265 µs`, `-71.4%` worker RAM, `#6679`), `placePlants-L2-v2` SIMD (`49.4×`, `#6668`), `atmosphere-hifi` LUTs (`129 / 11.4 µs`, `#6676`), `inscriptions.glyphAtlas` (`291 µs`, `#6684`), `keydown` LoAF fix (`#6671`), optics pass merge (`#6674`), and `#6522` fauna slope grounding (`#6682`).
   - Kept `label` (`78` chars `<= 80`) and `note` (`230` chars `<= 240`) within `apps/web/src/benchmarks/decoders.ts` caps, and kept `tools/bench/src/public-export/build.ts` at `555` LOC (`<= 600`).
2. **Public benchmarks snapshot (`docs/perf/public-benchmarks-snapshot.json`):**
   - Re-ran the full 36-suite pure-Node `bench:logic` ledger on `2593323d3` (`0` Chromium; `36/36` suites passed, `533` tasks, `162` A/B comparisons, `0` parity failures).
   - Regenerated `docs/perf/public-benchmarks-snapshot.json` via `pnpm --filter @arcward/tool-bench run export:public -- --logic-ledger <ledger> --commit 2593323d3 --generated-at 2026-12-15T21:20:00Z` and verified `--check` passes byte-identically.
   - Snapshot payload: **`50,769 B` raw (`9,638 B` gz)** (well under `250 kB` raw / `64 kB` gz caps), `28` Metal 3 GPU runs, `21` subsystems, `11` cold-boot timeline points.
   - WASM fleet totals: **`149` modules** (`+1` vs `148` in `#589`, `packages/worldgen` `73 -> 74`), **`56` SIMD modules** (`+1`), **`141` zero-import modules** (`+1`), `472,295 B` raw (`254,426 B` gz sum), **`610` initial pages (`38.13 MiB`)**, **`0` unbounded-memory modules**.
3. **Player-facing `/changelog` entry & static GitHub Pages (`docs/`):**
   - Added `docs/changelog/2026-12-15-world-wildlife-grounding-sculpted-craft-and-speed.md` (`16` PRs `<= 20` cap, plain-English player summary, sorts `#1` at top of `/changelog` and `docs/index.html`).
   - Rebuilt static GitHub Pages output via `node tools/site/build.ts` (`docs/index.html`, `docs/changelog/index.html`; `74` design docs, `14` changelog entries).

## Measurements on `2593323d3`

### Cold-boot production bundle (`pnpm --filter @arcward/web build` + `dev/worklet-dist.test.ts`)

| Artifact / Closure | Raw bytes | Gzip bytes | Ratchet cap (gz) |
| --- | ---: | ---: | ---: |
| `initialHtmlAndPreload` (index + 8 preloads) | — | **71,789 B** | 75,000 B |
| `onboarding-boot` | 170,713 B | **47,026 B** | 50,000 B |
| `boot-features` | 212,103 B | **67,730 B** | 102,000 B |
| `worldgen-boot` | 21,911 B | **7,347 B** | 12,000 B |
| `default-passes` (chunk / closure) | 667,746 B | **185,616 B** / 348,071 B | 198,000 B |
| `render-boot` (core / closure) | 151,284 B | **48,558 B** / 128,810 B | 290,000 B |
| `sim-boot` | 40,781 B | **14,379 B** | — |
| Build assets (`worklets` / `jsAssets` / `bootClosure`) | `35` / `668` / `72` | — | `<= 700` / `<= 75` |

### 36-suite pure-Node `bench:logic` highlights (`533` tasks, `162` pairs, `0` parity failures)

| Package / Suite | Benchmark | Pure-TS p50 | WASM p50 | Speedup | Notes |
| --- | --- | ---: | ---: | ---: | --- |
| `packages/worldgen` | `v2-tile-L0(great)` | 2,022.10 µs | **265.04 µs** | **7.63×** | 21.1% faster than V1 `tile-L0` (335.88 µs) (`#6679`) |
| `packages/worldgen` | `v2-tile-L2(great)` | 2,048.52 µs | **241.63 µs** | **8.48×** | 25.3% faster than V1 `tile-L2` (323.50 µs) (`#6679`) |
| `packages/worldgen` | `v2-tile-L4(small)` | 1,850.08 µs | **251.85 µs** | **7.35×** | 7.7% faster than V1 `tile-L4` (272.83 µs) (`#6679`) |
| `packages/worldgen` | `placePlants-L2-v2` | 21,387.71 µs | **432.83 µs** | **49.41×** | V2 vegetation SIMD (`#6668`) |
| `packages/worldgen` | `alpine-fjord tile-L0` | 52,063.19 µs | **279.25 µs** | **186.44×** | Worldgen headline row |
| `packages/render` | `inscriptions.glyphAtlas 768x512` | 1,261.21 µs | **291.17 µs** | **4.33×** | TS down 32.8× from 41,396 µs in `#589` (`#6684`) |
| `packages/render` | `atmosphere.lut legacy 12pg` | 2,365.19 µs | **279.02 µs** | **8.48×** | New render headline row after `#6684` |
| `packages/render` | `atmosHifi.transmittance 128x32` | 415.58 µs | **129.25 µs** | **3.21×** | `#6676` |
| `packages/render` | `atmosHifi.skyView 64x32` | 59.31 µs | **11.38 µs** | **5.21×** | `#6676` |
| `packages/sim` | `terminator batch-64` | 483.04 µs | **9.50 µs** | **50.85×** | Sim headline row |
| `packages/sim` | `building-128` | **5.96 µs** | — | — | Pure-TS (`6.39 µs` p95) |
| `packages/audio` | `soundscape` (4096f block) | 3,935.67 µs | **190.17 µs** | **20.70×** | Audio headline row |
| `apps/web` | `sim-boot` cold V8 parse (8 chunks) | **7,551.58 µs** | — | — | Down from 9,547.27 µs in `#589` |
| `apps/collector` | `/_/obs` (100) / `RegionShardDO` (64) | **62.54 µs** / **10.92 µs** | — | — | `render_topo_card` 3,761.42 µs |

## Verification

- `pnpm --filter @arcward/tool-bench exec vitest run src/public-export/public-export.test.ts` — **9/9 PASS** (6.05 s)
- `pnpm --filter @arcward/web exec vitest run dev/benchmarks.test.ts src/benchmarks/benchmarks.test.ts src/changelog/changelog.test.ts` — **13/13 PASS** (288 ms)
- `pnpm --filter @arcward/web exec vitest run dev/worklet-dist.test.ts` — **1/1 PASS**
- `node tools/site/build.ts --check` & `node --test tools/site/build.test.ts` — **6/6 PASS** (119 ms)
- Stage-1 off-GPU `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — **`pnpm check passed on ad8c0cbfb in 13 s`** (`24/24` repo checks, `3/3` affected Turbo tasks, `@arcward/tool-bench:test:node` 29/29 files / 180/180 tests PASS)
- Stage-2 full `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict` (after merging `origin/main@4acc34bb9`, including `@arcward/tool-bench:test:browser` 17/17 on real Metal 3) — executed on the final pushed commit; exact-head `pnpm check passed on <sha>` receipt posted on `PR #6689`.
