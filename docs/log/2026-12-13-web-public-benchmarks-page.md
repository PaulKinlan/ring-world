# Session Log — #5629 `web-public-benchmarks-page`

- **Date:** 2026-12-13
- **Author:** `[antigravity gemini-4-hydrogen]`
- **Branch:** `antigravity/feat-5629-web-public-benchmarks-page`
- **Task Spec:** `docs/tasks/web-public-benchmarks-page.md` (Wave 37, Batch 2)
- **Design:** `docs/design/69-public-changelog-and-benchmarks.md`, `docs/design/67-ui-house-style.md`
- **Draft PR:** `#5771` (`Closes #5629`)

## What Was Built (Strictly Inside `owns`)

- `apps/web/dev/benchmarks.ts` (`115` LOC) & `apps/web/dev/benchmarks.test.ts`:
  - Exports `benchmarksDataPlugin(repoRoot)`, `resolveBenchmarksSnapshotFile`, and `copyBenchmarksSnapshot`.
  - Serves `docs/perf/public-benchmarks-snapshot.json` at `/benchmarks/data.json` during `vite dev` (`Cache-Control: public, max-age=300`, `CORP: same-origin`, `nosniff`, `405` non-GET/HEAD, `404` when absent) and copies to `dist/benchmarks/data.json` during `vite build`.
- `apps/web/benchmarks/index.html` (`298` LOC, `11,528 B` raw / `2,877 B` gzip):
  - Standalone HTML5 entry with inline `--aw-*` Design 67 dark theme tokens, skip link, OG/Twitter tags, `:focus-visible`, `prefers-contrast: more`, `prefers-reduced-motion: reduce`, `forced-colors: active`, `@media (pointer: coarse)` (`min-height: 44px`), external `<script type="module" src="/src/benchmarks/entry.ts">`, and **zero** inline `<script>` tags.
- `apps/web/src/benchmarks/` (`<= 568` LOC per module, zero engine/game imports, zero DOM HTML sinks):
  - `types.ts` (`231` LOC) & `decoders.ts` (`568` LOC): strict runtime validators (`decodePublicBenchmarksSnapshot`, `decodeCommunityBenchmarksSummary`) rejecting prototype-pollution keys, NaN/Infinity, negative sizes, software GPU adapters, unknown GPU vendors, and buckets below `k >= 5`.
  - `snapshot-mirror.ts` (`199` LOC): temporary Rule-2 local mirror covering all 19 packages + `apps/web` + `apps/collector`, `4/19` CI `.bench.*` coverage, `176` WASM modules (`516,243 B` raw / `277,678 B` gz / `636` pages / `94` unbounded), Metal 3 laptop/retina ledger runs, and cold-boot diet timeline (`#5627` companion).
  - `dom.ts` (`66` LOC) & `charts.ts` (`270` LOC): safe `createElement` / `createElementNS` + `textContent` inline `<svg>` charts for Metal 3 GPU per-pass latencies and cold-boot gzip trends (`170 kB` / `90 kB` budget lines).
  - `subsystems-view.ts` (`287` LOC): accessible `role="radiogroup"` filters (`All`, `Pure JS/TS`, `WASM + TS`, `GPU WGSL`), network speed toggle (`50 Mbps Wi-Fi` vs `10 Mbps 4G`), sort control, `N_amortize` (`∞ (JS/TS wins)` when JS wins), `64 KiB` × resident threads, unbounded memory warning badges, residency classes, and `4/19` coverage meter.
  - `community-view.ts` (`271` LOC): fetches `/_/benchmarks/summary?window=<7d|30d|90d>` with `AbortController` (`5s` timeout), renders `k >= 5` community & RUM tiers + `suppressedBuckets` count, and falls back gracefully on offline/429/503/empty states.
  - `view.ts` (`354` LOC) & `entry.ts` (`14` LOC): renders all 5 sections + prominent `Run benchmark on your device` CTA (`/bench/phone/`, `>= 44px`).
- Tests:
  - `apps/web/src/benchmarks/benchmarks.test.ts` (`4` Node unit tests)
  - `apps/web/dev/benchmarks.test.ts` (`3` Node plugin & static-guard tests)
  - `apps/web/src/benchmarks/benchmarks.browser.test.ts` (Playwright browser tests for desktop `1280×800`, mobile `375×812`, keyboard radiogroup filtering, XSS escaping, and HTTP `503` fallback)

## Measurements & Checks

- **Asset Weight (`+0 B` on bare `/`):**
  - `apps/web/benchmarks/index.html`: `11,528 B` raw / `2,877 B` gzip
  - Combined unminified HTML + all 9 TypeScript modules (`totalRaw = 91,192 B`): `22,514 B` gzip (`<= 25,600 B` ceiling even prior to Vite minification)
- **Hygiene:** `0` unsafe HTML sinks, `0` inline scripts, `0` local paths, all non-test `.ts` files `<= 568` LOC.
- **Node & Typecheck:**
  - `pnpm --filter @arcward/web typecheck`: PASS (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json`)
  - `pnpm --filter @arcward/web exec vitest run --project node src/benchmarks/benchmarks.test.ts dev/benchmarks.test.ts`: PASS (`2/2` files, `7/7` tests in `203 ms`)
- **Off-GPU Strict Check (`--browser=none`):** `env -u CI pnpm check --strict --browser=none` passed on `fb5524871` (`35 s`; `22/22` repo checks `5.0 s`, `biome` `1572` files, `vite build`, `@arcward/web:test:node` `421/421` files / `2459/2459` tests, `bundle-budget: passed`). Re-running on final commit after dynamic chart cap label + multi-capture `<select>` refinement.
- **Chromium Browser Tests (`benchmarks.browser.test.ts`):** Queued for `[chromium-slot]` after `@verifier` Part-1 PASS and `#5627` merge.
