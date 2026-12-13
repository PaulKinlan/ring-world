---
id: bench-web-boot-parse-fetch
title: "Production JS fetch/parse/eval, worker cold-boot waterfall, OPFS/SW cache & live WASM residency benchmark in apps/web"
milestone: M4
wave: 38
package: apps/web
owns:
  - apps/web/src/bench/boot-lifecycle.bench.ts
  - apps/web/src/bench/boot-lifecycle.test.ts
  - apps/web/src/bench/wasm-residency-snapshot.ts
  - apps/web/package.json
depends_on: []
critical_path: false
size: M
design:
  - 08-performance-and-observability.md
  - 14-threads-and-workers.md
  - 24-streaming-and-lod.md
  - 64-perf-dashboard-and-hill-climbing.md
  - 70-llm-wasm-decision-framework.md
---

## Goal

Give `apps/web` (`307,278` runtime TS LOC, `990` built production JS chunks, `0` `.bench.ts` files today) an automated, repeatable lifecycle benchmark covering the exact browser boot bottlenecks exposed by our `2026-12-13` audit and `#5607`: HTML entry + modulepreload fetch bytes, cold V8 ESM parse/compile latency across `index.html`, `worldgen-boot`, `sim-boot`, `render-boot`, `net`, and `audio` worklets (`246.5 ms` total / `112.6 ms` boot worker CPU sum today!), base64 WASM chunk duplication (`3.44×` / `519` blobs across `dist/assets/*.js`), OPFS tile cache & Service Worker hit-vs-miss paths, SPA ring-hop navigation cost, and a lightweight runtime WASM residency snapshot utility.

## Consumes

- Built `apps/web/dist/` production artifacts (when present; cleanly skips or warns with build hint if `dist/` is absent in minimal Node test runs).
- Existing `apps/web/src/workers/opfs-tile-cache.ts`, `apps/web/src/sw.ts`, `apps/web/src/integration/detmath-seed.ts`, and `apps/web/src/bench/collect.ts`.
- `BUDGETS.firstViewMs` (`5000 ms`) and `BUDGETS.mainThreadBlockMs` (`50 ms`) from `@arcward/core`.

## Produces

- `apps/web/src/bench/wasm-residency-snapshot.ts`: pure-TS utility (zero DOM globals required; safe in Node and browsers) that analyzes built `apps/web/dist/assets/*.js` chunk graphs, computes exact static import closures for `index.html`, `worldgen`, `sim`, `render`, `net`, and `audio` worklets, detects SHA-256 WASM base64 duplication across worker sub-builds, and emits a structured `WebBootLifecycleSnapshot` JSON report.
- `apps/web/src/bench/boot-lifecycle.bench.ts`: Vitest/Node benchmark suite measuring:
  1. Cold V8 ESM parse (`vm.SourceTextModule`) of `index.html` eager graph, `worldgen-boot`, `sim-boot`, `render-boot`, `net`, and `audio` worklets;
  2. Pure-TS `opfs-tile-cache` key hashing, serialization, LRU eviction, and mock-OPFS hit-vs-miss throughput;
  3. Pure-TS `sw.ts` route classification & cache-key matching latency;
  4. Pure-TS SPA ring-hop URL parse + flag resolution + `detmath-seed` worker handoff overhead;
  5. Live `WebBootLifecycleSnapshot` duplication & parse scorecard directly tracking progress on `#5607`.
- `apps/web/src/bench/boot-lifecycle.test.ts`: deterministic Node unit tests validating `wasm-residency-snapshot.ts` graph closure, SHA-256 duplication math, and zero-exception handling when `dist/` is absent.
- `apps/web/package.json`: additive `"bench:lifecycle"` script running the Node lifecycle benchmark cleanly (zero Chromium needed).

## Steps

1. Write `boot-lifecycle.test.ts` first against synthetic small chunk graphs (verifying static closure, SHA-256 WASM blob deduplication counting, and graceful empty-dist behavior).
2. Implement `apps/web/src/bench/wasm-residency-snapshot.ts` cleanly (`<= 600` LOC, zero raw `performance.now()`).
3. Write `apps/web/src/bench/boot-lifecycle.bench.ts` covering pure-JS/TS `apps/web` runtime paths (OPFS tile cache, SW router, SPA hop/flag resolve, `detmath-seed`) AND built `dist` V8 ESM parse + WASM duplication metrics.
4. Wire `"bench:lifecycle"` into `apps/web/package.json` without changing dependencies, `vite.config.ts`, or `pnpm-lock.yaml`.
5. Run `pnpm --filter @arcward/web build`, `pnpm --filter @arcward/web run bench:lifecycle`, `vitest run src/bench/boot-lifecycle.test.ts`, `biome check`, and `tsc --noEmit`; record baseline metrics in `docs/log/YYYY-MM-DD-bench-web-boot-parse-fetch.md`.

## Definition of done

- `pnpm --filter @arcward/web run bench:lifecycle` completes in `< 30 s` in Node (`0` Chromium required) and prints per-worker chunk counts, gzip-9 KiB, V8 ESM parse ms, embedded WASM duplication factor, OPFS/SW hit-vs-miss µs, and SPA ring-hop µs.
- `apps/web/src/bench/boot-lifecycle.test.ts` passes with `0` skips and `0` reliance on pre-built `dist/` inside unit tests.
- Zero edits to `apps/web/vite.config.ts`, runtime app boot code, or `packages/*`.
- `pnpm check --strict` passes on the PR head.

## Out of scope

- Changing `apps/web/vite.config.ts` Rolldown `codeSplitting` or fixing `#5607`'s 277-module boot waterfall (this task builds the measurement harness so `#5607` fixes can prove exact parse & request wins).
- Browser Playwright GPU runs (handled by existing `tools/bench`).
