# Session Log — #5629 `web-public-benchmarks-page`

- **Date:** 2026-12-13
- **Author:** `[antigravity gemini-4-hydrogen]`
- **Branch:** `antigravity/feat-5629-web-public-benchmarks-page`
- **Task Spec:** `docs/tasks/web-public-benchmarks-page.md` (Wave 37, Batch 2)
- **Design:** `docs/design/69-public-changelog-and-benchmarks.md`, `docs/design/67-ui-house-style.md`
- **PR:** `#5771` (`Closes #5629`)

## What Was Built (Strictly Inside `owns`)

- `apps/web/dev/benchmarks.ts` (`115` LOC) & `apps/web/dev/benchmarks.test.ts` (`97` LOC):
  - Exports `benchmarksDataPlugin(repoRoot)`, `resolveBenchmarksSnapshotFile`, and `copyBenchmarksSnapshot`.
  - Serves `docs/perf/public-benchmarks-snapshot.json` at `/benchmarks/data.json` during `vite dev` (`Cache-Control: public, max-age=300`, `CORP: same-origin`, `nosniff`, `405` non-GET/HEAD, `404` when absent) and copies to `dist/benchmarks/data.json` during `vite build`.
  - Decodes the real committed `docs/perf/public-benchmarks-snapshot.json` (`#5627`, landed at `c9763937b`) against `decodePublicBenchmarksSnapshot` (`21` subsystems, `28` Apple Metal 3 hardware runs, `164` WASMs).
- `apps/web/benchmarks/index.html` (`298` LOC, `11,528 B` raw / `2,877 B` gzip):
  - Standalone HTML5 entry with inline `--aw-*` Design 67 dark theme tokens, skip link, OG/Twitter tags, `:focus-visible`, `prefers-contrast: more`, `prefers-reduced-motion: reduce`, `forced-colors: active`, `@media (pointer: coarse)` (`min-height: 44px`), external `<script type="module" src="/src/benchmarks/entry.ts">`, and **zero** inline `<script>` tags.
- `apps/web/src/benchmarks/` (`<= 568` LOC per module, zero engine/game imports, zero DOM HTML sinks):
  - `types.ts` (`231` LOC) & `decoders.ts` (`568` LOC): strict runtime validators (`decodePublicBenchmarksSnapshot`, `decodeCommunityBenchmarksSummary`) rejecting prototype-pollution keys, NaN/Infinity, negative sizes, software GPU adapters, unknown GPU vendors, and buckets below `k >= 5`.
  - `dom.ts` (`66` LOC) & `charts.ts` (`270` LOC): safe `createElement` / `createElementNS` + `textContent` inline `<svg>` charts for Metal 3 GPU per-pass latencies and cold-boot gzip trends (`115 kB` / `90 kB` dynamic budget lines).
  - `subsystems-view.ts` (`287` LOC): accessible `role="radiogroup"` filters (`All`, `Pure JS/TS`, `WASM + TS`, `GPU WGSL`), network speed toggle (`50 Mbps Wi-Fi` vs `10 Mbps 4G`), sort control, `N_amortize` (`∞ (JS/TS wins)` when JS wins), `64 KiB` × resident threads, unbounded memory warning badges, residency classes, and CI `.bench.*` coverage meter.
  - `community-view.ts` (`271` LOC): fetches `/_/benchmarks/summary?window=<7d|30d|90d>` with `AbortController` (`5s` timeout), renders `k >= 5` community & RUM tiers + `suppressedBuckets` count, and falls back gracefully on offline/429/503/empty states.
  - `view.ts` (`377` LOC) & `entry.ts` (`14` LOC): fetches `/benchmarks/data.json` cleanly (deleted temporary Rule-2 mirror once `#5627` merged) and renders all 5 sections + prominent `Run benchmark on your device` CTA (`/bench/phone/`, `>= 44px`).
- Tests:
  - `apps/web/src/benchmarks/benchmarks.test.ts` (`3` Node unit tests)
  - `apps/web/dev/benchmarks.test.ts` (`4` Node plugin, live-snapshot decoding, & static-guard tests)
  - `apps/web/src/benchmarks/benchmarks.browser.test.ts` (Playwright browser tests for desktop `1280×800`, mobile `375×812`, keyboard radiogroup filtering, XSS escaping, missing `/benchmarks/data.json` fallback, and HTTP `503` fallback)

## Measurements & Checks

- **Asset Weight (`+0 B` on bare `/`):**
  - `apps/web/benchmarks/index.html`: `11,528 B` raw / `2,877 B` gzip
  - Combined unminified HTML + all 8 TypeScript modules (`totalRaw = 77,921 B`): `18,559 B` gzip (`<= 25,600 B` ceiling even prior to Vite minification)
- **Hygiene:** `0` unsafe HTML sinks, `0` inline scripts, `0` local paths, all non-test `.ts` files `<= 568` LOC.
- **Off-GPU Strict Check (`--browser=none`):** Pending run on un-mirrored head after `c9763937b` merge.
- **Chromium Browser Tests (`benchmarks.browser.test.ts`):** Queued for `[chromium-slot]` after `@verifier` Part-1 delta + slot release.
