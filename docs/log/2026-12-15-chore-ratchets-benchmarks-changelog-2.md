# Log: Post-wave cold-boot ratchets, 36-suite `/benchmarks` refresh, `/changelog`, and `docs/` rebuild (#6602)

- **Issue:** #6602 (`found`, `perf`, `size-M`, refs `#5374`, `#5376`)
- **PR:** #6603
- **Branch:** `antigravity/chore-ratchets-benchmarks-changelog-2`
- **Contributor:** `antigravity wave41-builder`
- **Base:** `origin/main` (`8b5361dd9`)
- **Constraint check:** zero `packages/core` / `pnpm-lock.yaml` / `package.json` / runtime gameplay edits; zero Chromium launched during Stage 1 (`--browser=none`).

## 1. Cold-boot gzip ratchets & production dist guards

Built `@arcward/web` (`pnpm --filter @arcward/web build`) on `8b5361dd9` (`2.02 s`, `3,388` modules) and measured `apps/web/dist` with Node's default `gzipSync` (matching `tools/check/src/ratchets/bundle-budget.ts`):

| Metric | Raw | Gzip / Count (measured) | Old ceiling | New ceiling | Headroom |
| --- | ---: | ---: | ---: | ---: | ---: |
| Bare `/` `index.html` + initial preload graph (`8` preloads) | n/a | `71,235 B` gz | `75,000 B` | `75,000 B` (kept) | `5.3%` |
| `onboarding-boot-*.js` | `169,222 B` | `46,660 B` gz | `50,000 B` | `50,000 B` (kept) | `7.2%` |
| `boot-features-*.js` (`-32.5%` in #6570) | `280,572 B` | `90,907 B` gz | `144,000 B` | **`102,000 B`** | `12.2%` |
| `worldgen-boot-*.js` (`-83.1%` in #6546) | `21,629 B` | `7,277 B` gz | `46,000 B` | **`12,000 B`** | `64.9%` (`+4.7 KiB`) |
| Frame-1 `default-passes-*.js` (`-37.0%` in #6536) | `643,759 B` | `179,336 B` gz | `300,000 B` | **`198,000 B`** | `10.4%` |
| `render-boot` static closure (`5` chunks, `-35.4%` in #6539) | `844,157 B` | `272,990 B` gz (`273,099 B` w/o sourcemap) | none | **`290,000 B`** | `6.2%` |
| Emitted JS chunks (`jsAssets`) | n/a | `668` | `830` | **`700`** | `4.8%` (`+32`) |
| Static boot closure (`bootClosure`) | n/a | `70` | `80` | **`75`** | `7.1%` (`+5`) |

- Updated `COLD_BOOT_BUDGET_BYTES` in `tools/check/src/ratchets/bundle-budget.ts` and assertions in `tools/check/src/ratchets/ratchets.test.ts` (`13/13` passing). Verified against real `apps/web/dist`: `0` errors at default caps, and all `5` checks fire with the exact measured byte totals when invoked with `1 B` budgets.
- Updated `apps/web/dev/worklet-dist.test.ts`: tightened `bootClosure <= 75`, tightened `jsAssets <= 700`, and added `renderClosureGz <= 290_000` (computed across the `render-boot` static import closure via `gzipSync`, logged in `[worklet-dist]`). Verified `worklet-dist.test.ts` `1/1` passing (`build=1552ms`, `worklets=35`, `jsAssets=668`, `preloads=8`, `bootClosure=70`, `renderClosureGz=273099`).

## 2. 36-suite `/benchmarks` logic snapshot (`tools/bench/src/public-export/build.ts`, `docs/perf/public-benchmarks-snapshot.json`)

- Ran full `CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --json <scratch>/logic-ledger-6602.json --quiet` (`0` Chromium): **`36/36` suites passed, `532` tasks, `162` A/B pairs, `0` parity failures**.
- Notable measured p50 highlights from the 36-suite ledger:
  - `apps/web` cold V8 ESM parse: `index eager` `2.66 ms` (`8` chunks), `worldgen-boot` `5.38 ms` (`6` chunks), `sim-boot` `7.96 ms` (`8` chunks), `render-boot` `8.13 ms` (`5` chunks, down from `11.28 ms` / `8` chunks).
  - `packages/worldgen`: `featuresNear(warm)` `0.375 µs`, `featuresNear(cold) r=8000` `84.30 ms`, `heroLandmarksNear(2400m warm)` `0.50 µs`, `heroLandmarksNear(widen 2.4k->6k->12k warm)` `4.67 µs`, `modelSitesFor(L2 5x5)` `161.92` vs `29.00 µs` (`5.58x` `WASM_WINS`), `vistaHunt(warm-ctx)` `188.77 µs`, `alpine-fjord tile-L0` `52.24 ms` vs `293.63 µs` (`177.9x`).
  - `packages/sim`: `building-128` `130.50` vs `13.46 µs` (`9.70x` `WASM_WINS`), `terminator batch-64` `515.17` vs `10.00 µs` (`51.5x`).
  - `packages/ringspec` & `packages/rng`: `ringKey + sectorSizeM (64x)` `188.40 µs` (down from `1,142.25 µs`), `fingerprint64 (4 KiB)` `5.58 µs`, `deriveSeed + seed32 (256)` `234.88 µs`.
  - `packages/light`: `squares 5k (cached)` `900.67 µs`, `artificial 5k (cached)` `954.88 µs`, `artificial 5k` `11.56` vs `4.25 ms` (`2.72x` `WASM_WINS`).
  - `tools/models`: `sculpt/sdf-surface-nets 64^3 (35-op)` `103.10` vs `12.23 ms` (`8.43x` `WASM_WINS`), `sculpt/taubin 12x` `2.59x` `WASM_WINS`.
- Appended the `2026-12-15` `8b5361dd9` cold-boot timeline point (`9` points total, `note` `<= 240` chars to match `apps/web/src/benchmarks/decoders.ts`) and regenerated `docs/perf/public-benchmarks-snapshot.json` on merged `origin/main@50746f1ac` (`--commit 50746f1ac --generated-at 2026-12-15T14:55:00Z`):
  - **`49,858 B` raw / `9,277 B` gz**, **`28`** verified Apple Metal-3 GPU runs preserved, **`21`** subsystems, **`16/19` (`84.2%`)** package coverage (`32` package suite files), **`149`** WASM modules (`55` SIMD, `141` zero-import, `611` initial pages = `38.19 MiB`, `0` unbounded).
  - Verified byte-identical via `export:public --check`, `public-export.test.ts` (`9/9`), `apps/web/dev/benchmarks.test.ts` (`4/4`), and `apps/web/src/benchmarks/benchmarks.test.ts` (`3/3`).

## 3. Player `/changelog` entry & GitHub Pages `docs/` rebuild

- Added `docs/changelog/2026-12-15-faster-starts-calmer-audio-and-sculpted-world.md` (plain-English player summary of today's landed performance, audio/visual restraint, mobile UI, and 3D shape improvements; zero model names, zero local paths, zero internal jargon).
- Rebuilt static GitHub Pages output via `node tools/site/build.ts` (`5` files: `docs/index.html`, `docs/changelog/index.html`, `docs/architecture/index.html`, `docs/research/index.html`, `docs/site.css`; `74` design docs, `12` changelog entries).
- Verified `node tools/site/build.ts --check`, `node --test tools/site/build.test.ts` (`6/6`), and `apps/web/src/changelog/changelog.test.ts` (`6/6`).

## 4. Found issue filed

- **#6606** (`found`, `bug`, `size-S`, unassigned): `tools/check/src/ui-hygiene.test.ts:18` and `tools/check/src/cli.test.ts:11` call `runAll(REPO_ROOT)` without `{ skipBundleBudget: true }`, which can race concurrent `@arcward/web:build` (`emptyOutDir: true`) when a PR touches both `tools/check` and `apps/web`.
