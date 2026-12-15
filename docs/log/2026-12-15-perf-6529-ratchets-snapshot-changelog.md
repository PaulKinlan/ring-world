# Log: Ratchet worldgen-boot + boot-features, refresh /benchmarks snapshot, Dec 15 /changelog (#6529)

- **Issue:** #6529 (`found`, `perf`, `size-S`, refs `#5374`, `#5375`, `#5376`)
- **Branch:** `antigravity/perf-6529-ratchets-snapshot-changelog`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`79c236e36`)
- **Constraint check:** zero lockfile / `package.json` / gameplay edits; zero Chromium launched (Stage 1 `--browser=none`).

## 1. Cold-boot gzip ratchets (`tools/check/src/ratchets/bundle-budget.ts`, `ratchets.test.ts`)

Built `@arcward/web` (`pnpm --filter @arcward/web build`) on `79c236e36` and measured `apps/web/dist` with the ratchet's own default `gzipSync`:

| Chunk | Raw | Gzip (measured) | Old ceiling | New ceiling | Headroom |
| --- | ---: | ---: | ---: | ---: | ---: |
| Bare `/` `index.html` + initial preload graph | n/a | `70,904 B` | `75,000 B` | `75,000 B` (kept) | `5.8%` |
| `onboarding-boot-*.js` | `169,500 B` | `46,698 B` | `90,000 B` | **`50,000 B`** | `7.1%` |
| `boot-features-*.js` (from `boot-shell`, `-36.2%` in #6448) | `472,767 B` | `134,671 B` | none | **`144,000 B`** | `6.9%` |
| `worldgen-boot-*.js` (worker entry, `-72.5%` in #6435) | `113,548 B` | `43,151 B` | none | **`46,000 B`** | `6.6%` |
| Frame-1 `default-passes-*.js` | `990,072 B` | `284,856 B` | `310,000 B` | **`300,000 B`** | `5.3%` |

- `boot-features` and `worldgen-boot` are found by the existing breadth-first walk from the `index.html` preload graph (`boot-features` 1 hop from `boot-shell`, `worldgen-boot` 3 hops via the `worldgen` loader), so stale hashed generations in a reused `dist/` are ignored (#5527). The four lazy-chunk checks now share one `checkLazyChunk` helper; `bundle-budget.ts` is `253` LOC.
- New unit test covers `boot-features` / `worldgen-boot` pass, fail, and stale-generation exclusion; the ceiling test asserts all five caps.
- Verified on the real build: default budgets report `0` errors, and with `1 B` budgets all five checks fire with the exact measured sizes above.
- Re-built on the Stage 2 merge with `origin/main@75c559418`: `0` errors at default caps; measured bare `/` `70,893 B`, onboarding `46,696 B`, `boot-features` `134,678 B`, `worldgen-boot` `43,151 B`, `default-passes` `284,856 B` gz.
- `jsAssets`: `824` emitted JS files against the existing `<= 830` assertion in `apps/web/dev/worklet-dist.test.ts` (`0.7%` headroom, already tight); left unchanged to avoid touching `apps/web`.

## 2. `/benchmarks` snapshot (`tools/bench/src/public-export/build.ts`, `docs/perf/public-benchmarks-snapshot.json`)

- `COLD_BOOT_BUDGETS.onboardingBootGz` `90,000 -> 50,000` to match the ratchet; appended the `2026-12-15` `79c236e36` timeline point (`70,904 B` bare `/`, `46,698 B` onboarding).
- `CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --json <scratch>/logic-ledger.json --quiet`: `32` suites, `510` tasks, `157` pairs, `0` task parity failures; `31/32` suites ok. The failing suite is `packages/audio/src/biome-voices.bench.ts`, whose coverage assertion still expects `17` audio WASM files after #6454 pruned one (`16` now). Filed as #6531; its `50` task timings are still in the ledger. Highlights:
  - `packages/worldgen` `oneill-banded tile-L0`: `53.92 ms` TS vs `283.50 us` WASM (`190.21x`); `overview(512x32)`: `35.47 ms` vs `498.58 us` (`71.14x`)
  - `packages/render` `inscriptions.glyphAtlas 768x512`: `46.21 ms` vs `340.29 us` (`135.80x`)
  - `packages/audio` `soundscape` `4096f`: `4.06 ms` vs `211.65 us` (`19.20x`)
  - `packages/sim` `terminator batch-64`: `0.22 ms` vs `9.50 us` (`23.56x`)
  - `apps/web` boot closures: `worldgen-boot` `4.49 ms` (`6` chunks), `sim-boot` `6.73 ms`, `render-boot` `11.28 ms`
- After merging `origin/main@75c559418` for Stage 2, the render subsystem's source wire size changed (`10,516,099 -> 10,540,851 B` raw), so the snapshot was regenerated on the merged tree: `node tools/bench/src/public-export/cli.ts --logic-ledger <ledger> --commit 75c559418 --generated-at 2026-12-15T11:12:00Z` then `--check`: `Snapshot OK (49307 B raw, 9099 B gz, 28 GPU runs, 21 subsystems)`. Logic timings still come from the `79c236e36` ledger; `149` WASM modules (`55` `v128`, `141` zero-import, `0` unbounded), coverage `16/19` (`84.2%`), `8` cold-boot points.

## 3. Public `/changelog` and static pages

- Added two player-facing entries (`docs/changelog/2026-12-15-world-discoveries-day-tools-and-iphone-safari.md`, `docs/changelog/2026-12-15-smaller-downloads-smoother-starts-and-climbs.md`) covering #6477, #6505, #6524 and #6435, #6448, #6464, #6474, #6480, #6484. All fields are within the README limits (titles `75` / `66`, summaries `192` / `152`, highlights `<= 86` chars).
- `node tools/site/build.ts && node tools/site/build.ts --check`: `5` static files, `74` design docs, `11` changelog entries; regenerated `docs/changelog/index.html` and `docs/index.html`.

## Verification

- `pnpm --filter @arcward/tool-check exec vitest run src/ratchets/ratchets.test.ts`: `13/13`.
- `pnpm --filter @arcward/tool-bench exec vitest run src/public-export`: `9/9`.
- `pnpm --filter @arcward/web exec vitest run --project node src/changelog/changelog.test.ts dev/benchmarks.test.ts src/benchmarks/benchmarks.test.ts`: `3/3` files, `13/13` tests.
- `node --test tools/site/build.test.ts`: `6/6`.
- Stage 1 `pnpm check --strict --browser=none` receipt is on the pull request.

## Limitations

- Sizes are from one local `darwin-arm64` build; gzip output is deterministic for identical input, but any later merge that changes these chunks changes the numbers.
- No GPU or browser measurements were taken (Stage 1 only).
