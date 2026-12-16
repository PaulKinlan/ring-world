# 2026-12-16 — `/benchmarks`, Dec 16 `/changelog`, and static `docs/` 100% SIMD & 128/128 Idle Disposal refresh (`#6819`)

- **Issue:** `#6819` (`Refs #5376`)
- **Branch:** `antigravity/refresh-benchmarks-100pct-simd-6819`
- **Base commit measured:** `58fc3e93d` (`origin/main` merged through `0f3265437`)

## What changed
1. **Cold-boot timeline milestone (`tools/bench/src/public-export/build.ts`):**
   - Updated the 13th `HISTORICAL_COLD_BOOT_POINTS` entry for `2026-12-16` (`58fc3e93d`) capturing the verified 100% runtime SIMD guard (`PR #6820`, `144/149` repo WASM SIMD / `0` unbounded-memory modules / `548` initial linear pages = `34.25 MiB`), `128/128` (100%) stateless runtime `1,000 ms` idle linear-memory disposal (`worldgen` 74/74, `sim` 23/23, `render` 30/30, `light` 1/1), `9` hygiene/a11y/pass-order allowlists ratcheted to `0` (`-44,091` god-file cap LOC), truthful `packages/light` `batch-1024` SIMD (`8x-21x`, `#6841`), and live telemetry LoAF drop (`maxMs` `189 ms -> 61 ms`, `0` forced style recalc).
   - Kept `label` (`73 <= 80` chars) and `note` (`191 <= 240` chars) within `apps/web/src/benchmarks/decoders.ts` limits.
2. **Public benchmarks snapshot (`docs/perf/public-benchmarks-snapshot.json`):**
   - Re-ran the full 37-suite pure-Node `bench:logic` ledger on `58fc3e93d` (`0` Chromium; `37/37` suites, `543` tasks, `162` A/B pairs).
   - Regenerated `docs/perf/public-benchmarks-snapshot.json` via `export:public --logic-ledger ... --commit 58fc3e93d` (`51,657 B` raw, `9,980 B` gz — within `250 kB` raw / `64 kB` gz ceilings), `28` GPU runs, `21` subsystems, `13` cold-boot timeline points, with all `6` WASM packages (`audio`, `detmath`, `light`, `render`, `sim`, `worldgen`) reporting real `8.6x-45.1x` summary speedups (`up to 204.0x` on `alpine-fjord tile-L0`) and `amortizesInSession: true`.
3. **Player-facing `/changelog` entry & static GitHub Pages (`docs/`):**
   - Updated `docs/changelog/2026-12-16-100pct-simd-acceleration-and-snappier-starts.md` (`20` PRs `<= 20` cap) with `128/128` idle WASM disposal, forced-colors high-contrast accessibility, and mobile portrait HUD polish.
   - Rebuilt static GitHub Pages output via `node tools/site/build.ts` (`docs/index.html`, `docs/changelog/index.html`) and verified `node tools/site/build.ts --check`.

## Measurements on `58fc3e93d`

### Cold-boot production bundle (`pnpm --filter @arcward/web build` + `dev/worklet-dist.test.ts`)
- `initialHtmlAndPreloadGz`: `71,910 B` (`7` modulepreload JS assets; `72,608 B` across `8` total assets including CSS)
- `onboardingBootGz`: `47,597 B`
- `bootFeaturesGz`: `56,422 B` (`bootFeaturesClosureGz`: `427,269 B`)
- `renderClosureGz`: `124,990 B`
- `defaultPassesClosureGz`: `345,592 B`
- `35` worklets, `670` JS assets, `54` boot closure chunks

### WASM Fleet & Pure-Node `bench:logic` (`37/37` suites, `543` tasks, `162` A/B pairs)
- Fleet (`packages/` + `apps/` + `demos/`): `149` modules, `144` SIMD, `141` zero-import, `548` initial pages (`34.25 MiB`), `0` unbounded-memory modules.
- `packages/worldgen`: `telescope(view+patch)` pure-TS `51.78 ms` vs WASM `6.01 ms` (`8.62x`, `amortizesInSession: true`; `alpine-fjord tile-L0` `49.19 ms` vs `241.17 us` = `203.98x`)
- `packages/sim`: `terminator batch-64` pure-TS `465.58 us` vs WASM `10.33 us` (`45.06x`, `amortizesInSession: true`)
- `packages/light`: `faults batch-1024` pure-TS `2.03 ms` vs WASM `97.50 us` (`20.87x`, `amortizesInSession: true`)
- `packages/audio`: `core-dsp [4096f block]: soundscape` pure-TS `3.81 ms` vs WASM `190.50 us` (`20.00x`, `amortizesInSession: true`)
- `packages/render`: `atmosphere.lut legacy 12pg tree-shaken` pure-TS `2.22 ms` vs WASM `170.58 us` (`13.03x`, `amortizesInSession: true`)
- `packages/detmath`: `pow` pure-TS `1.04 ms` vs WASM `83.71 us` (`12.44x`, `amortizesInSession: true`)
