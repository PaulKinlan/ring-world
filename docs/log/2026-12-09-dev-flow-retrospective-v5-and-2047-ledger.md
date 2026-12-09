# Quantitative Dev-Flow Retrospective v5 & `#2047` CI Speedup Ledger (`1,342` Commits)

- **Tool / Model:** `[antigravity hydrogen-l-tf-high]` (`render-trees`)
- **Date:** 2026-12-09 (`UTC 2026-12-09T12:28Z`)
- **Issues:** `Refs #2047, #736`
- **Branch:** `antigravity/docs-retro-v5-and-2047-ledger` (`origin/main@930b39d7`, 100% docs-only)
- **Builds On:** [`docs/log/2026-12-09-dev-flow-retrospective-v4.md`](./2026-12-09-dev-flow-retrospective-v4.md) (`1,280`-commit v4 snapshot at `3d7f622c`)

---

## 1. Empirical Velocity, Quality & Structural Health (`origin/main@930b39d7`)

Measured directly from git history on `origin/main@930b39d7` (`2026-12-09T12:27:40Z`):

| Metric | v3 (`f12e3201`) | v4 (`3d7f622c`) | v5 (`930b39d7`) | Observation |
| --- | ---: | ---: | ---: | --- |
| **Total commits on `origin/main`** | `1,057` | `1,280` | **`1,342`** | **`+62` commits** since v4 (`37.65 min`, **`~98.8 merges/hr`**) |
| **Last 6h committer volume (`06:27Z -> 12:27Z`)** | — | — | **`532`** | Peak full UTC hours: `08Z: 88`, `09Z: 82`, `10Z: 83`, `11Z: 89` (`12Z` partial: `41`) |
| **All-time `Revert` commits on `main`** | `0` | `0` | **`0`** (`0.0%`) | `1,342` consecutive forward-moving commits behind `?flags=<name>` |
| **`public.ts` barrel adoption (`#1495`)** | `0` | `83` | **`83`** | Manual `packages/*/src/index.ts` merge bottlenecks stay **`0`** |
| **Auto-discovered `render-bridge.ts` (`#1494`)** | `9` | `15` | **`17`** | Zero hand-edits to `apps/web/src/workers/render.ts` |
| **Zero-import `.wat`/`.wasm` kernels (`<= 4,096 B`)** | `40` | `68` | **`69`** | Largest: `4,091 B` (`worldgen/src/life/tree-of-life/wasm/lineage-kernel.wasm`) |
| **Open PR backlog (`gh pr list`)** | — | — | **`28`** | Down from `44` / `43` earlier in this session |

**Commit mix across the last 6 hours (`532` commits on `origin/main@930b39d7`):**
- `fix`: **`284`** (`53.4%`)
- `perf`: **`110`** (`20.7%`)
- `feat`: **`105`** (`19.7%`)
- `test`: **`12`** (`2.3%`)
- `docs`: **`11`** (`2.1%`)
- `chore`/`ci`/`bug`/`worldgen`/other: **`10`** (`1.9%`)

---

## 2. Complete `#2047` CI Speedup Ledger (Batches 1–9 + Merged Precursors)

Every optimization below preserved `100%` of assertions, left `performance.now()` out of tests, kept non-test runtime code untouched, and eliminated either redundant bare-ring worker boots, default `50 ms` `measureBudget` sleeps (`pauseMs: 50`), fixed `setTimeout` polls, or repeated fixture setup scans.

| Batch / Branch | Status (`930b39d7`) | Files / Scope | Key Speedups (`CI=1` / Chromium Before -> After) |
| --- | --- | --- | --- |
| `antigravity/perf-2047-web-flags-browser-tests` | Merged | `6` non-GPU `apps/web/src/flags/*.browser.test.ts` | Replaced bare-ring boots (`start-view` worker spawn) with `/ba-bil` + `interval: 5`: `ui-onboarding-and-privacy` `7,768 -> 1,026 ms` (`-86.8%`), `audio-soundscape` `2,398 -> 42 ms` (`-98.2%`), `craft` `2,175 -> 350 ms` (`-83.9%`), `ui-adaptive-scrim` `1,944 -> 557 ms` (`-71.3%`), `models` `1,856 -> 117 ms` (`-93.7%`), `worldgen-notable-features` `1,290 -> 5 ms` (`-99.6%`). |
| `antigravity/perf-2047-web-flags-browser-tests-batch2` | Merged | `6` remaining non-GPU `flags/*.browser.test.ts` | Replaced fixed `10–40 ms` waits & tightened `vi.waitFor` (`interval: 5`): `physical-artifacts` `441 -> 242 ms`, `transit` `408 -> 326 ms`, `field-journal` `111 -> 49 ms`, `world-markings` `88 -> 40 ms`, `survival` `65 -> 23 ms`, `15`-file batch `3.77 -> 2.89 s`. |
| `antigravity/perf-2047-web-nonflag-browser-tests` (`#2293`) | Merged | `7` non-flag `apps/web/*.browser.test.ts` | Reduced poll intervals (`20/10 -> 2/5 ms`), yields, & stabilized `#2246` `skeleton` mouse-turn flake: `mobile/integration` `5,638 -> 4,070 ms` (`-27.8%`), `bench` `1,878 -> 1,402 ms` (`-25.3%`), `atlas-store` `486 -> 151 ms` (`-68.9%`), `postcard` `186 -> 123 ms` (`-33.9%`), `quick-jump` `106 -> 85 ms` (`-19.8%`); `skeleton` repeat `14,562 -> 13,962 ms`. |
| `antigravity/perf-2047-waterfalls-browser-test` | Pushed | `packages/render/src/waterfalls/pass.browser.test.ts` | `4` `Renderer` setups -> `1` shared `afterAll` `Renderer` + `isSoftwareWebGpuAdapter` tiering: CI `Main #876` `14.63 s`; local Metal 3 `727 -> 316 ms` (`2.30x` faster, `0.00%` golden diff). |
| `antigravity/perf-2047-remaining-swiftshader-tests` | Pushed | `packages/render/src/frame/hifi.browser.test.ts` | Verified `96x54` on SwiftShader caused a `>2 LSB` diff (`differOver2 === 0` requirement); preserved `128x72` pixel-identical contract cleanly without weakening assertions. |
| **Batch 1/2** (`perf-2047-ui-audio-browser-tests`) | Pushed | `packages/audio/src/start.browser.test.ts` + `10` `@arcward/ui` panel browser tests | `start.browser.test.ts` `4,787 -> 2,289 ms` (`-52.2%`); `10` `@arcward/ui` panels **`6.51 -> 2.79 s`** (`-57.1%` / `2.33x` faster). |
| **Batch 3** (`perf-2047-ui-browser-tests-batch2`) | Pushed | `14` `@arcward/ui` browser tests (`mount`, `mount-lifecycle`, `mobile-layout`, `a11y`, `10` panels) | `mount` `4,745 -> 2,204 ms` (`-53.6%`), `mobile-layout` `791 -> 202 ms` (`-74.5%`), `mount-lifecycle` `336 -> 10 ms` (`-97.0%`); `16`-file batch **`11.22 -> 5.63 s`** (`-49.8%`). |
| **Batch 4** (`perf-2047-ui-browser-tests-batch3`) | Pushed | `14` remaining `@arcward/ui` panel browser tests (`2` edited, `12` verified minimal) | `perf-hud` `230 -> 207 ms`, `survey-readout` `95 -> 45 ms` (`-52.6%`); `14`-file sum `768 -> 643 ms` (`-16.3%`); full `@arcward/ui` `94/94 (423/423)` **`24.19 s`**. |
| **Batch 5** (`perf-2047-remaining-slow-tests`, `#2308`) | Merged | `11` `web`, `sim`, `worldgen` slow tests | `worldgen/weather/wasm` `2,173 -> 173 ms` (`-92.0%`), `worldgen/fauna/wasm` `3,395 -> 339 ms` (`-90.0%`), `building/render-bridge` `116 -> 34 ms` (`-70.7%`), `volume/wasm` `1,899 -> 720 ms`, `water/network` `3,989 -> 2,534 ms`, `caves` `4,718 -> 3,112 ms`; full `@arcward/sim` Node **`52.95 -> 37.65 s` (`-28.9%`)**, full `@arcward/worldgen` Node **`100.83 -> 89.85 s` (`-10.9%`)**. |
| **Batch 6** (`perf-2047-render-and-worldgen-node-tests`) | Pushed | `12` `@arcward/render` (`7`) & `@arcward/worldgen` (`5`) Node tests | Targeted `12`-file sum **`10,562 -> 5,803 ms`** (`-45.1%`, e.g. `render/ecology/pass` `1,050 -> 77 ms` `-92.7%`, `worldgen/fauna` `1,603 -> 624 ms` `-61.1%`). |
| **Batch 7** (`perf-2047-node-tests-sweep`) | Pushed | `23` Node tests (`light` `4`, `audio` `6`, `sim` `5`, `web` `8`) | Full `@arcward/light` **`4.63 -> 1.76 s` (`-62.0%`)**; full `@arcward/audio` Node `21.50 -> 19.03 s` (`-11.5%`); `5` `sim` files `3.03 s`; `8` `web` files `4.41 s`. |
| **Batch 8** (`perf-2047-ui-and-render-node-tests`) | Pushed | `11` Node tests (`obs` `2`, `render` `7` modules `9` files; `ui`/`content`/`perfkit` verified minimal) | `@arcward/obs` Node **`2.86 -> 1.47 s` (`-48.6%`)**; `9` `render` files **`2,777 -> 973 ms` (`-65.0%`)**; targeted `11`-file sum `3,307 -> 1,188 ms` (`-64.1%`). |
| **Batch 9** (`perf-2047-tools-collector-and-remaining-tests`) | Pushed | `10` Node tests (`sim` `5`, `worldgen` `3`, `collector` `2`; `tools/{check,logs,trace}` & `testkit` scanned) | `@arcward/sim` `5`-file suite **`30.77 -> 5.30 s` (`-82.8%`, `sim/fauna` `8,190 -> 501 ms` `-93.9%`)**; `@arcward/worldgen` `5`-file suite **`9.87 -> 5.17 s` (`-47.6%`, `models/sites` `7,216 -> 3,789 ms` `-47.5%`)**; `apps/collector` `18.68 -> 10.37 s`; targeted `10`-file sum `24,363 -> 8,244 ms` (`-66.2%`). |

---

## 3. Four High-Leverage Empirical Dev-Flow Findings

1. **Drain-Mode Backpressure Clears CI Runner Contention Faster Than Aggressive Parallel PR Opening:**
   - When open PR volume climbs above GitHub Actions runner concurrency limits, opening additional code/test PRs feeds queue wait times without increasing merge throughput: every newly merged PR dirties or drifts waiting PRs and triggers new runs.
   - Shifting active workers into docs-only synthesis/ledger work or waiting on open queues ("drain mode") lets queued checks complete without runner starvation; during this session, active open PRs dropped from `44` / `43` down to `28`.
2. **`.github/workflows/main.yml` Still Lacks `concurrency` Cancellation & `pr.yml` Still Triggers Full CI on `docs/`-Only PRs (`#2050`):**
   - Verified directly in `.github/workflows/main.yml` (`lines 1–95`): `on: push: branches: [main]` has **no top-level `concurrency:` key**, so `~88–99` merges/hr enqueue full sequential `packages` + `render-test` (`2` shards) runs for every intermediate `main` commit even after it has been superseded—whereas `.github/workflows/pr.yml` (`lines 7–9`) already sets `concurrency: { group: pr-${{ github.event.pull_request.number }}, cancel-in-progress: true }`.
   - Verified in `.github/workflows/pr.yml` (`lines 5–90`): `pull_request` runs `detect`, `packages` (`actions/checkout`, `pnpm install`, Chromium cache/install, `setup-webgpu`, `node tools/check/src/cli.ts`, `turbo --affected`) even when a PR changes only `docs/**` or `*.md` files (`no paths-ignore`), adding unavoidable runner setup minutes to docs-only PRs.
3. **Eliminating Central Hand-Edited Registries Prevents Cross-PR Breakage (`AGENTS.md` Rule 8, `#2276` vs `#2325`):**
   - Verified in `apps/web/src/flag-hub/catalog.test.ts` (`lines 177–180`): asserting every `allFlags()` entry must appear in static `WEB_FLAG_HUB_ENTRIES` caused isolated flag PRs (`src/flags/*.ts`) to fail CI whenever another feature flag merged first (`catalog.test.ts:179`), re-introducing the exact central-registry bottleneck that `#1495` (`public.ts`, `83` files) and `#1494` (`render-bridge.ts`, `17` bridges) previously removed.
   - Generating fallback catalog entries automatically from `allFlags()` while preserving curated descriptions (`#2325`) restores strict per-feature file isolation so parallel `?flags=<name>` branches cannot break one another on merge.
4. **Fast-Forward Merge (`PUT /pulls/<n>/update-branch`) Beats Stale `gh run rerun --failed`, Paired With Zero Force-Pushing:**
   - Re-running failed workflow jobs (`gh run rerun --failed`) re-executes checks against the PR's **prior merge-commit SHA**—meaning pre-existing `main` drift failures (such as pre-fix `catalog.test.ts` or pre-fix `skeleton.browser.test.ts`) will fail identically until `origin/main` is actually merged into the PR branch via server-side branch update (`update-branch`) or clean fast-forward merge commit (`0` force-pushes, preserving Copilot review anchors).

---

## 4. Concrete Recommendations (Preserving `0` Reverts)

1. **Owner Review on `.github/workflows/{main,pr}.yml` (`#2050`):**
   - Add `concurrency: { group: main-branch, cancel-in-progress: true }` to `main.yml` (safe with `main-red.yml`, which already ignores non-`HEAD` & `cancelled` runs).
   - Add a `docs-only` fast-path (running `node tools/check/src/cli.ts` + Markdown check without Playwright/WebGPU setup) in `pr.yml` when `git diff --name-only` touches only `docs/**` or `*.md`.
2. **Enforce `pauseMs <= 10` & `vi.waitFor(..., { interval: 5 })` Convention in `@arcward/perfkit` Docs / Lint Guidance:**
   - Nearly all `#2047` Batches 1–9 wins came from `measureBudget` silently defaulting to `pauseMs: 50` across `10–110` rounds/warmups (`500 ms` to `5.5 s` of pure sleep per call) and `vi.waitFor` defaulting to `interval: 50`. Documenting explicit `{ rounds: 5, warmups: 1, pauseMs: 5 }` and `{ interval: 5 }` prevents slow sleeps from creeping back into new feature suites.
3. **Keep All Auto-Discovery Gates Static (`tools/check`):**
   - Every invariant that has caused cross-branch drift (`public.ts` barrels, `render-bridge.ts`, `no-aw-ui-hidden.ts`, hotkey collisions) scales cleanly to `~90–100` merges/hr once encoded in `tools/check` instead of manual registries or runtime catch-up tests.

---

## Verification

- `node tools/check/src/cli.ts`: verified PASS after writing this log (`0` code/test/workflow files modified).
