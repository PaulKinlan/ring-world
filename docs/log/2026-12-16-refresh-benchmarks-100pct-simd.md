# 2026-12-16 — `/benchmarks`, Dec 16 `/changelog`, and static `docs/` 100% SIMD refresh (`#6819`)

- **Issue:** `#6819` (`Refs #5376`)
- **Branch:** `antigravity/refresh-benchmarks-100pct-simd-6819`
- **Base commit measured:** `bc6be87df` (`origin/main`)

## What changed
1. **Cold-boot timeline milestone (`tools/bench/src/public-export/build.ts`):**
   - Appended the 13th `HISTORICAL_COLD_BOOT_POINTS` entry for `2026-12-16` (`bc6be87df`) capturing the verified 100% runtime SIMD milestone (`144/149` repo WASM SIMD / `146/146` runtime + tooling outside the `4` deterministic `detmath` reference tables and `1` demo binary, `0` unbounded-memory modules, `548` initial linear pages = `34.25 MiB` down `-6` pages from `554`), live telemetry LoAF drop (`maxMs` `189 ms -> 61 ms`, `0` forced style recalc), mobile `390×844` fixes (`#6782`), and Waves 53–56 Water House & ridge-skyline milestones.
   - Kept `label` (`77 <= 80` chars) and `note` (`211 <= 240` chars) within `apps/web/src/benchmarks/decoders.ts` limits.
2. **Public benchmarks snapshot (`docs/perf/public-benchmarks-snapshot.json`):**
   - Re-ran full 37-suite pure-Node `bench:logic` ledger on `bc6be87df` (`0` Chromium; `37/37` suites, `543` tasks, `167` A/B pairs).
   - Regenerated `docs/perf/public-benchmarks-snapshot.json` (`51,679 B` raw, `9,979 B` gz — within `250 kB` raw / `64 kB` gz ceilings), `28` GPU runs, `21` subsystems (`84.2%` package coverage), `13` cold-boot timeline points.
3. **Player-facing `/changelog` entry & static GitHub Pages (`docs/`):**
   - Added `docs/changelog/2026-12-16-100pct-simd-acceleration-and-snappier-starts.md` (`12` PRs `<= 20` cap).
   - Rebuilt static GitHub Pages output via `node tools/site/build.ts` (`docs/index.html`, `docs/changelog/index.html`).

## Measurements on `bc6be87df`

### Cold-boot production bundle (`pnpm --filter @arcward/web build` + `dev/worklet-dist.test.ts`)
- `initialHtmlAndPreloadGz`: `71,918 B` (`7` modulepreload links / `8` preloads total)
- `onboardingBootGz`: `47,574 B`
- `bootFeaturesGz`: `56,375 B` (`bootFeaturesClosureGz`: `426,988 B`)
- `renderClosureGz`: `124,994 B`
- `defaultPassesClosureGz`: `345,592 B`
- `35` worklets, `670` JS assets, `54` boot closure chunks

### WASM Fleet & Pure-Node `bench:logic` (`37/37` suites, `543` tasks, `167` A/B pairs)
- Fleet (`packages/` + `apps/` + `demos/`): `149` modules, **`144` SIMD (`+39` from `105` in `#6792`)**, `141` zero-import, **`548` initial pages (`34.25 MiB`, down `-6` pages)**, `0` unbounded-memory modules (`packages/` + `tools/` runtime+tooling excluding `4` `detmath` scalar tables = `146/146` SIMD).
- `packages/worldgen` (`alpine-fjord tile-L0`): pure-TS `50.01 ms` vs WASM `235.13 us` (`212.68x`)
- `packages/sim` (`terminator batch-64`): pure-TS `479.98 us` vs WASM `10.08 us` (`47.60x`)
- `packages/audio` (`core-dsp [4096f block]: soundscape`): pure-TS `4.05 ms` vs WASM `190.54 us` (`21.24x`)
- `packages/render` (`atmosphere.lut legacy 12pg tree-shaken`): pure-TS `2.36 ms` vs WASM `175.46 us` (`13.43x`)
- `packages/detmath` (`pow`): pure-TS `1.04 ms` vs WASM `82.46 us` (`12.61x`)
