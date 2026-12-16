# 2026-12-16 — `/benchmarks`, Dec 16 `/changelog`, and static `docs/` refresh (`#6789`)

- **Issue:** `#6789` (Refs `#5376`, `#5374`)
- **Branch:** `antigravity/benchmarks-changelog-docs-refresh-1`
- **Base commit measured:** `9f9fe3f9e` (`origin/main`)

## What changed

1. **Cold-boot timeline milestone (`tools/bench/src/public-export/build.ts`):**
   - Appended the 12th `HISTORICAL_COLD_BOOT_POINTS` entry for `2026-12-16` (`9f9fe3f9e`), recording the verified bare `/` closure (`71,825 B` gz, `7` modulepreload links / `8` preloads total), `onboarding-boot` (`47,444 B` gz), `boot-features` (`56,379 B` gz, down from `67,730 B`), `render-boot` closure (`124,992 B` gz, down from `128,810 B`), `54` boot closure chunks (down from `72`), `105/149` WASM SIMD modules (`-56` initial linear pages / `-3.50 MiB`), `24/24` biome SIMD, `life/{placement,pass2-batch,shapes}` SIMD, render-worker SIMD (`fauna`, `trees`, `atmosphere`, `water`, `waterfalls`, `building`, `terrain/select`, `digging`, `world-markings`), Waves 53–56 Sill Weir Water House landmarks, and mobile touch/layout improvements.
   - Kept `label` (`72` chars `<= 80`) and `note` (`207` chars `<= 240`) inside `apps/web/src/benchmarks/decoders.ts` limits.
2. **Public benchmarks snapshot (`docs/perf/public-benchmarks-snapshot.json`):**
   - Re-ran the full 37-suite pure-Node `bench:logic` ledger on `9f9fe3f9e` (`0` Chromium; `37/37` suites passed, `543` tasks, `167` A/B comparisons, `0` parity failures).
   - Regenerated `docs/perf/public-benchmarks-snapshot.json` (`51,247 B` raw, `9,822 B` gz — well inside `250 kB` raw / `64 kB` gz ceilings), `28` Apple Metal 3 GPU runs, `21` subsystems (`16/19` benchmarked packages = `84.2%`), `12` cold-boot timeline points.
   - WASM fleet progression since `2593323d3` (`#6689`): `149` modules (`494,934 B` raw, `269,077 B` gz sum), **`105` SIMD modules (`+49` from `56`)**, **`141` zero-import modules**, **`554` initial pages (`34.63 MiB`, down `-56` pages / `-3.50 MiB` from `610` pages / `38.13 MiB`)**, **`0` unbounded-memory modules**.
3. **Player-facing `/changelog` entry & static GitHub Pages (`docs/`):**
   - Added `docs/changelog/2026-12-16-water-house-landmarks-100pct-biome-simd-and-trimmer-boot.md` (`20` PRs `<= 20` cap, plain-English highlight of Sill Weir water house encounter, `24/24` biome + flora/render SIMD, RAM/pass pruning, and startup LoAF fixes).
   - Rebuilt static GitHub Pages output via `node tools/site/build.ts` (`docs/index.html`, `docs/changelog/index.html`; `74` design docs, `15` changelog entries).

## Measurements on `9f9fe3f9e`

### Cold-boot production bundle (`pnpm --filter @arcward/web build` + `dev/worklet-dist.test.ts`)
- `initialHtmlAndPreload`: **`71,825 B`** gz (`7` modulepreload links + HTML; ratchet cap `75,000 B`)
- `onboarding-boot`: **`47,444 B`** gz (ratchet cap `50,000 B`)
- `boot-features`: **`56,379 B`** gz (down from `67,730 B` in `#6689`; ratchet cap `102,000 B`)
- `render-boot` closure: **`124,992 B`** gz (down from `128,810 B`; ratchet cap `290,000 B`)
- `default-passes` closure: **`345,592 B`** gz (down from `348,071 B`)
- Build assets: `35` worklets, `670` JS assets, `54` boot closure chunks (down from `72`), `bootFeaturesClosureGz=425533`.

### Pure-Node `bench:logic` highlights (`37/37` suites, `543` tasks, `167` A/B pairs)
| Package | Primary Snapshot Benchmark | Pure-TS | WASM | Speedup |
| --- | --- | ---: | ---: | ---: |
| `packages/worldgen` | `alpine-fjord tile-L0` | 54.38 ms | **245.83 µs** | **221.22×** |
| `packages/sim` | `terminator batch-64` | 467.92 µs | **9.54 µs** | **49.04×** |
| `packages/audio` | `core-dsp [4096f block]: soundscape` | 3.90 ms | **195.50 µs** | **19.94×** |
| `packages/render` | `atmosphere.lut legacy 12pg tree-shaken` | 2.19 ms | **164.38 µs** | **13.29×** |
| `packages/detmath` | `pow` | 1.03 ms | **87.08 µs** | **11.84×** |

## Verification
- `pnpm --filter @arcward/tool-bench run export:public -- --check --logic-ledger <ledger-json> --commit 9f9fe3f9e --generated-at 2026-12-16T03:12:00.000Z` — `Snapshot OK (51247 B raw, 9822 B gz, 28 GPU runs, 21 subsystems)`
- `node tools/site/build.ts --check` & `node --test tools/site/build.test.ts` — **6/6 PASS** (`74` design docs, `15` changelog entries)
- `pnpm --filter @arcward/tool-bench exec vitest run src/public-export/public-export.test.ts` — **9/9 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node dev/benchmarks.test.ts src/benchmarks/benchmarks.test.ts src/changelog/changelog.test.ts dev/worklet-dist.test.ts` — **14/14 PASS**
- Full-workspace `pnpm check` run on final pushed commit (`env -u CI pnpm check`).
