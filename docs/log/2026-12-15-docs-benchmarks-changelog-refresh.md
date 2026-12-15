# 2026-12-15 — Refresh public `/benchmarks` snapshot, `/changelog`, and static `docs/` (#6664)

- **Role:** `[antigravity light]`
- **Issue:** #6664 (Refs #5376, #5374, #5375)
- **Branch:** `antigravity/docs-benchmarks-changelog-refresh` (from `origin/main@f43a9092b`)

## 1. Cold-boot measurements on `origin/main@f43a9092b`

Measured from `pnpm --filter @arcward/web build` (`4.57 s`, `3,375` modules) + `dev/worklet-dist.test.ts`:

| Metric | Raw | Gzip / Count | Ceiling |
| --- | ---: | ---: | ---: |
| Bare `/` `index.html` + initial preload graph (`8` preloads) | n/a | `71,820 B` gz | `75,000 B` |
| `onboarding-boot-*.js` | `170,022 B` | `46,875 B` gz | `50,000 B` |
| `boot-features-*.js` (`-25.5%` vs `#6603` via `#6649`) | `212,099 B` | `67,736 B` gz (`67,735 B` test) | `102,000 B` |
| `worldgen-boot-*.js` | `21,909 B` | `7,348 B` gz | `12,000 B` |
| Frame-1 `default-passes-*.js` | `667,746 B` | `185,615 B` gz (`346,252 B` closure) | `198,000 B` |
| `render-boot` static closure (`-53.0%` vs `#6603` via `#6634`) | n/a | `128,267 B` gz (`48,064 B` core chunk) | `290,000 B` |
| `start-view-search-*.js` (`#6619` decoupled from `sim-shared`) | `93 B` | `104 B` gz | n/a |
| Emitted JS chunks (`jsAssets`) / `bootClosure` | n/a | `671` / `72` (`35` worklets) | `700` / `75` |

## 2. 36-suite `/benchmarks` logic snapshot (`tools/bench/src/public-export/build.ts`, `docs/perf/public-benchmarks-snapshot.json`)

- Ran full pure-Node `CI=true pnpm --filter @arcward/tool-bench run bench:logic -- --json <scratch>/logic-ledger-6664.json --quiet` (`0` Chromium): **`36/36` suites passed, `531` tasks, `161` A/B pairs, `0` parity failures**.
- Notable measured p50 highlights on `f43a9092b`:
  - `apps/web` cold V8 ESM parse: `index eager` `3.72 ms` (`8` chunks), `render-boot` `4.54 ms` (`5` chunks, down from `8.13 ms`), `worldgen-boot` `6.75 ms` (`6` chunks), `sim-boot` `9.55 ms` (`8` chunks).
  - `packages/worldgen`: `transit(route-orbital)` **`24.00 µs`** p50 / `34.21 µs` p95 (`#6632` contracted A*), `alpine-fjord tile-L0` `49.47 ms` vs `286.17 µs` (`172.86×`).
  - `packages/sim`: `building-128` (`pure-ts` after retiring `building-kernel.wasm` in `#6656`) **`6.17 µs`** p50 / `13.06 µs` p95 (beating both old `130.50 µs` TS and `13.46 µs` WASM!), `terminator batch-64` `530.54` vs `9.46 µs` (`56.10×`).
  - `apps/collector`: `RegionShardDO 44B pose fan-out` `1.25 µs` (`8` peers) / `5.25 µs` (`32` peers) / **`10.83 µs`** (`64` peers, `#6648`); `/_/obs checkBatch+planBatch+D1prep` `20.83 µs` (`10`) / **`67.21 µs`** (`100`) / **`249.00 µs`** (`500`), HTTP e2e (100 events) **`93.50 µs`** (`#6657`).
  - `packages/audio`: `habitat-acoustics` **`4.17 µs`** vs `36.75 µs` (`8.82×`), `music 128f` **`6.50 µs`** vs `25.29 µs` (`3.89×`; `4096f` `194.83 µs` vs `1,035.79 µs`, `5.32×`), `soundscape/reverb 128f` **`1.96 µs`** vs `4.00 µs` (`2.04×`, `JS_WINS_REVERT: 1 -> 0`), `soundscape 4096f` `3,839.38` vs `190.73 µs` (`20.13×`, `#6640`).
- Appended the `2026-12-15` `f43a9092b` cold-boot timeline entry (`10` points total; `label` `70 <= 80` chars, `note` `233 <= 240` chars) in `tools/bench/src/public-export/build.ts` (`546` LOC <= `600`).
- Regenerated `docs/perf/public-benchmarks-snapshot.json` via `export:public --logic-ledger <scratch>/logic-ledger-6664.json --commit f43a9092b --generated-at 2026-12-15T18:55:00Z`:
  - **`50,308 B` raw / `9,440 B` gz**, **`28`** verified Apple Metal-3 GPU runs preserved, **`21`** subsystems, **`16/19` (`84.2%`)** coverage (`32` package suite files), **`148`** WASM modules (`23` sim WASMs after retiring `building-kernel.wasm`, `55` SIMD, `140` zero-import, `610` initial pages = `38.13 MiB`, `0` unbounded).
  - Verified byte-identical via `export:public --check`, `public-export.test.ts` (`9/9`), `apps/web/dev/benchmarks.test.ts` (`4/4`), and `apps/web/src/benchmarks/benchmarks.test.ts` (`3/3`).

## 3. Player `/changelog` entry & static GitHub Pages `docs/` rebuild

- Added `docs/changelog/2026-12-15-world-variety-sculpted-skies-and-faster-hops.md` (plain-English player summary of Dec 15 evening highlights: 5-star procedural worlds + `fogHueShiftRgb` + groundcover sync + chained discovery leads, sculpted `rim-spires`/`starship-docks`/`sky-flocks`, optics consolidation, narrow-window HUD clearance, progressive `startViewTransition` ring swaps, Enforced Trusted Types CSP, Chrome HTML-in-Canvas capture, and cold-boot/algorithm/SIMD wins; zero model names, zero local paths).
- Rebuilt static GitHub Pages output via `node tools/site/build.ts` (`5` files; `74` design docs, `13` changelog entries; updates `docs/index.html` and `docs/changelog/index.html`).
- Verified `node tools/site/build.ts --check`, `node --test tools/site/build.test.ts` (`6/6`), and `apps/web/src/changelog/changelog.test.ts` (`6/6`).

## Verification
- Stage 1 (`0` Chromium, `aa84e8a53`, merged onto `origin/main@64e808d53`): `CI=true pnpm install --offline --frozen-lockfile && env -u CI pnpm check --strict --browser=none` — **`pnpm check passed on aa84e8a53 in 13 s`** (`repo checks` `24/24` in `4.0 s`, `@arcward/tool-bench` `3/3` in `8.6 s`: `lint` `183` clean, `typecheck`, `test:node` `29/29` / `177/177` incl. `public-export.test.ts` `9/9`); plus `export:public --check`, `node tools/site/build.ts --check`, `tools/site/build.test.ts` (`6/6`), `apps/web` `dev/benchmarks.test.ts` (`4/4`), `src/benchmarks/benchmarks.test.ts` (`3/3`), and `src/changelog/changelog.test.ts` (`6/6`).
- Stage 2 (full `pnpm check --strict` incl. `@arcward/tool-bench:test:browser` `17/17` Apple Metal-3 visual refs): recorded in the exact-head PR receipt comment on `PR #6665`.
