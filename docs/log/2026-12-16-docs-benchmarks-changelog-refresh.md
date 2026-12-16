# 2026-12-16 — `/benchmarks`, Dec 16 `/changelog`, and static `docs/` refresh (`#6789`)

- **Issue:** `#6789` (Refs `#5376`, `#5374`)
- **Branch:** `antigravity/benchmarks-changelog-docs-refresh-1`
- **Base commit measured:** `8912707b1` (`origin/main`)

## What changed

1. **Cold-boot timeline milestone (`tools/bench/src/public-export/build.ts`):**
   - Appended the 12th `HISTORICAL_COLD_BOOT_POINTS` entry for `2026-12-16` (`8912707b1`), recording the verified bare `/` closure (`71,830 B` gz, `7` preloads), `onboarding-boot` (`46,901 B` gz), `boot-features` (`56,252 B` gz, down `-17%` from `67,730 B`), `render-boot` closure (`124,992 B` gz, down from `128,810 B`), `54` boot closure chunks (down from `72`), `103/149` WASM SIMD modules (`-56` initial linear pages / `-3.50 MiB`), `24/24` biome SIMD, `life/{placement,pass2-batch,shapes}` SIMD, render-worker SIMD (`fauna`, `trees`, `atmosphere`, `water`, `building`, `terrain/select`, `digging`, `world-markings`), and Waves 53–56 Sill Weir Water House landmarks.
   - Kept `label` (`70` chars `<= 80`) and `note` (`207` chars `<= 240`) inside `apps/web/src/benchmarks/decoders.ts` limits.
2. **Public benchmarks snapshot (`docs/perf/public-benchmarks-snapshot.json`):**
   - Re-ran the full 37-suite pure-Node `bench:logic` ledger on `8912707b1` (`0` Chromium; `37/37` suites passed, `543` tasks, `167` A/B comparisons, `0` parity failures).
   - Regenerated `docs/perf/public-benchmarks-snapshot.json` (`51,237 B` raw, `9,794 B` gz — well inside `250 kB` raw / `64 kB` gz ceilings), `28` Apple Metal 3 GPU runs, `21` subsystems (`16/19` benchmarked packages = `84.2%`), `12` cold-boot timeline points.
   - WASM fleet progression since `2593323d3` (`#6689`): `149` modules (`493,861 B` raw, `268,509 B` gz sum), **`103` SIMD modules (`+47` from `56`)**, **`141` zero-import modules**, **`554` initial pages (`34.63 MiB`, down `-56` pages / `-3.50 MiB` from `610` pages / `38.13 MiB`)**, **`0` unbounded-memory modules**.
3. **Player-facing `/changelog` entry & static GitHub Pages (`docs/`):**
   - Added `docs/changelog/2026-12-16-water-house-landmarks-100pct-biome-simd-and-trimmer-boot.md` (`20` PRs `<= 20` cap, plain-English highlight of Sill Weir water house encounter, `24/24` biome + flora/render SIMD, RAM/pass pruning, and startup LoAF fixes).
   - Rebuilt static GitHub Pages output via `node tools/site/build.ts` (`docs/index.html`, `docs/changelog/index.html`; `74` design docs, `15` changelog entries).

## Measurements on `8912707b1`

### Cold-boot production bundle (`pnpm --filter @arcward/web build` + `dev/worklet-dist.test.ts`)
- `initialHtmlAndPreload`: **`71,830 B`** gz (`1,248 B` HTML gz + `7` preloads; ratchet cap `75,000 B`)
- `onboarding-boot`: **`46,901 B`** gz (`170.41 kB` raw; ratchet cap `50,000 B`)
- `boot-features`: **`56,252 B`** gz (down from `67,730 B` in `#6689`; ratchet cap `102,000 B`)
- `render-boot` closure: **`124,992 B`** gz (down from `128,810 B`; ratchet cap `290,000 B`)
- `default-passes` closure: **`345,592 B`** gz (down from `348,071 B`)
- Build assets: `35` worklets, `670` JS assets, `54` boot closure chunks (down from `72`).

### Pure-Node `bench:logic` highlights (`37/37` suites, `543` tasks, `167` A/B pairs)
| Package / Suite | Benchmark | Pure-TS p50 | WASM p50 | Speedup |
| --- | --- | ---: | ---: | ---: |
| `packages/worldgen` | `alpine-fjord tile-L0` | 48.62 ms | **230.50 µs** | **210.91×** |
| `packages/worldgen` | `oneill-banded tile-L0` | 47.96 ms | **236.08 µs** | **203.15×** |
| `packages/worldgen` | `placePlants-L2-v2` | 19.97 ms | **377.63 µs** | **52.89×** |
| `packages/worldgen` | `placePlants-L2` | 4.99 ms | **229.27 µs** | **21.77×** |
| `packages/render` | `atmosphere.lut legacy 12pg` | 2.23 ms | **159.13 µs** | **14.02×** |
| `packages/render` | `digging.surfaceNets 16^3` | 509.48 µs | **44.88 µs** | **11.35×** |
| `packages/worldgen` | `waterNetwork(small)` | 10.51 ms | **1.09 ms** | **9.63×** |
| `packages/render` | `atmosHifi.skyView 64x32` | 64.96 µs | **11.67 µs** | **5.57×** |
| `packages/render` | `atmosHifi.transmittance 128x32` | 418.63 µs | **135.54 µs** | **3.09×** |
| `packages/worldgen` | `weatherBand(256x32)` | 93.29 µs | **42.92 µs** | **2.17×** |
| `packages/render` | `terrain.selectTilesInto` | 22.29 µs | **13.00 µs** | **1.72×** |

## Verification
- `pnpm --filter @arcward/tool-bench run export:public -- --check` — `Snapshot OK (51237 B raw, 9794 B gz, 28 GPU runs, 21 subsystems)`
- `node tools/site/build.ts --check` & `node --test tools/site/build.test.ts` — **6/6 PASS** (`74` design docs, `15` changelog entries)
- `pnpm --filter @arcward/tool-bench exec vitest run src/public-export/public-export.test.ts` — **9/9 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node dev/benchmarks.test.ts src/benchmarks/benchmarks.test.ts src/changelog/changelog.test.ts` — **13/13 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node dev/worklet-dist.test.ts` — **1/1 PASS**
