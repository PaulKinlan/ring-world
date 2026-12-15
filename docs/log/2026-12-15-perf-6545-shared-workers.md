# 2026-12-15 — Share chunk graph across the 8 ES Web Workers at build time (`#6545`)

- **Issue:** `#6545` (`Refs #5374`, `found,perf,size-M`)
- **Role:** `[antigravity m4-bundle]`
- **Branch:** `antigravity/perf-6545-shared-workers`
- **Base:** `origin/main@64d928124` (after `#6536` WGSL strip and `#6539` lazy render-worker worldgen)

## What changed

In Vite 8.3.8 (`bundleWorkerEntry`), every `?worker&url` import runs an isolated child
Rolldown build even when `worker.format === 'es'`. On `apps/web`, the 8 ES Web Workers
therefore shipped separate hashed copies of `layers` (4×), `core-shared` (4×),
`worldgen-shared` (8× across main + workers), and `worldgen-optin-shared` (3×), forcing
browsers to download duplicate worldgen/core JS across workers during cold boot.

This implements **Option B (two-graph build, B5 splitting)**:

- **`apps/web/dev/shared-workers.ts` (new):** a build-only Vite plugin
  (`arcward-shared-workers`, `apply: 'build'`, `enforce: 'pre'`) that intercepts
  `?worker&url` imports for the 8 `apps/web` ES Web Workers (`render`, `sim`, `worldgen`,
  `start-view`, `net`, `site-worker`, `world-probe.worker`, `patch-worker`) and runs one
  shared multi-entry `viteBuild` (`build.lib` ES format, `write: false`,
  `preserveEntrySignatures: false`, `output.minify: true`, `strictExecutionOrder: true`,
  `codeSplitting: createRolldownChunkConfig('worker')`).
  - **Why `build.lib`:** Vite's `getInsertPreload` checks `!config.isWorker && !config.build.lib`,
    so `build.lib` suppresses Vite's DOM-only `preload-helper` (`document.querySelector` /
    `window.dispatchEvent`) via public API with zero Vite internals patched. Because ES
    `build.lib` turns off Rolldown's output minifier by default, `output.minify: true` is
    set explicitly (matching `default-passes` baseline size).
  - **Forwarded config:** forwards `base`, `define` (`ARCWARD_BUILD*`,
    `ARCWARD_TELEMETRY`, plus `process.env.NODE_ENV`), `mode`, `assetsDir`, `target`,
    `sourcemap` (default `'hidden'`, emitting `.map` files and any non-JS assets), and
    `wgslStrip()`.
  - **URL emission & `--base` safety:** emits each output via
    `this.emitFile({ type: 'asset', fileName, source })` (with byte-equality deduplication
    and a hard error on conflicting collisions) and resolves each matching `?worker&url`
    import to `export default import.meta.ROLLUP_FILE_URL_<ref>;`. Vite's asset resolver
    turns that into `"/assets/<name>-<hash>.js"` (or `"<base>assets/..."` for
    `build-pages.ts` `--base`), keeping `worker-src 'self'` and `validateArcwardScriptUrl`
    intact (no `blob:` URLs).
  - **Self-reference guard (`sharedWorkersNestedRefPlugin`):** `src/workers/net.ts`
    transitively imports `net-worker-host.ts` -> `../workers/net.ts?worker&url`. Under
    `build.lib` (`isWorker === false`), Vite's `webWorkerPlugin` did not detect the
    self-import and initially emitted a duplicate 120 KB nested `net-*.js`. The companion
    plugin resolves `net.ts?worker&url` inside the child build to `self.location.href`
    (matching Vite's own `webWorkerPlugin` behavior) and asserts in `generateBundle` that
    the virtual module never lands in a different worker's chunk. In the emitted `dist/assets`,
    the two `net-*.js` files are the 143 B main-graph URL stub (which only exports the hashed
    worker URL) and the single 113,821 B `net` worker entry itself — not a duplicate worker
    bundle (and the two `layers-*.js` files are one for `main` plus one shared across all 6
    worldgen-using workers).
  - **Nested non-tracked workers:** none of the 8 ES workers import a non-tracked
    `?worker&url` (such as an AudioWorklet) today; if one ever did, it would fall back to
    Vite's default worker config (`worker: { format: 'es' }` without custom `worker.plugins`
    or `codeSplitting`).
  - **Unchanged boundaries:**
    - The 35 AudioWorklets under `packages/audio/**` are intentionally excluded so they
      stay on Vite's isolated worker path with zero external `import`s.
    - The `main` client graph is untouched (`0 B` raw change on bare `/` initial preloads;
      no DOM/UI chunks from `boot-shell`/`boot-features` can leak into workers).
    - Dev (`serve`) and `tools/bench` (`configFile: false`) are untouched.
- **`apps/web/dev/rolldown-chunks.ts`:** replaces the broad `worldgen-shared` and
  `worldgen-optin-shared` catch-alls in the `'worker'` target with
  `worldgen-core-shared` (`priority: 10`, below `layers` at `20`), scoped to
  `climate/`, `context/`, `terrain/`, `water/water-at.ts`, `overview/overview.ts`,
  `overview/wasm/`, and core `generators/` (`dispatch`, `lazy`, `lineage`,
  `oneill-banded-math`, `store`, `overview-wasm/`, `wasm/`). This prevents `sim-boot` and
  `worldgen-boot` from pulling opt-in worldgen (`ecology`, `features`, `life`, `volume`,
  `transit`, `weather`) into their cold closures; Rolldown splits any remaining opt-in
  overlap by exact importer. The `'main'` target is unchanged.
- **`apps/web/vite.config.ts`:** registers `sharedWorkers(import.meta.dirname, define)`
  first in the production `build` plugin list (before `wgslStrip()`). `serve` and
  `worker` configs are unchanged (so `worker` stays intact for AudioWorklets and tests).
- **`apps/web/dev/worklet-dist.test.ts`:** adds `worldgen-core-shared` to `#6538`'s
  `render-boot` zero-worldgen static-closure guard regex so the guard stays strict.
- **`apps/web/dev/shared-workers.test.ts` (new, 7 tests, ~2.8 s):** unit tests for
  `isWorkerUrlQuery`, `SHARED_ES_WORKER_ENTRIES` drift check against all non-bench
  `apps/web/src` `?worker&url` imports, `createSharedWorkersBuildConfig`, `vite.config.ts`
  wiring, `worldgen-core-shared` group isolation, root-relative `/assets/` URLs in
  `apps/web/dist`, plus a real production build with `base: '/ring-world/'` and
  `sourcemap: 'hidden'` verifying single shared `layers` across all 6 worldgen workers,
  single `core-shared` / `worldgen-core-shared`, zero `preload-helper`, hidden `.map`
  files with zero `sourceMappingURL`, single `net` worker entry, live `wgslStrip()`
  output on `default-passes`, and fresh-realm Node ESM TDZ probes across all 8 workers.

`tools/check/src/ratchets/bundle-budget.ts` is **not** changed here; ratchet tightening
(e.g. `worldgen-boot` `46 kB` -> `~10 kB`) happens separately.

## Why Option A (single graph with `main`) was skipped

A read-only scratch probe putting the 8 ES workers into `main`'s existing `codeSplitting`
saved an extra ~80–160 KiB gz (`main`'s `layers` + `boot-worldgen` overlap), but caused
workers to pull `boot-shell`, `boot-features`, `boot-ui`, and
`_virtual_arcward-default-boot-barrel` (60 worker chunks containing `document.`/`window.`,
`sim-boot` ballooning `228.9 -> 1,529.9 KiB gz`, `index.html` preloads growing
`69.2 -> 73.4 KiB gz`), and required patching Vite's `\0vite/preload-helper.js`. Option B
avoids all of that while capturing the bulk of the worker-side savings.

## Measurements

How: clean `rm -rf apps/web/dist && pnpm --filter @arcward/web build` on `64d928124`
before vs after this change, measuring Node `zlib.gzipSync` (default level, matching
`bundle-budget.ts`) over static JS import closures (unique URLs).

| Metric | Before (`64d928124`) | After (`#6545`) | Change |
| --- | ---: | ---: | ---: |
| Total JS files in `dist/assets` | 825 | 670 | **−155 (−18.8%)** |
| Total JS gzip bytes | 8,071,640 B | 5,942,954 B | **−2,128,686 B (−26.4%)** |
| Total JS raw bytes | 21,898,265 B | 16,866,370 B | **−5,031,895 B (−23.0%)** |
| `bootClosure` file count (`<= 80`) | 68 | 72 | +4 (headroom 8) |
| Bare `/` `index.html` + 8 preloads gz | 70,891 B | 70,894 B | +3 B (hash noise; 0 B raw) |
| `boot-features` gz | 134,673 B | 134,681 B | +8 B (0 B raw: 472,767 B) |
| `onboarding-boot` gz | 46,696 B | 46,704 B | +8 B (0 B raw: 169,500 B) |
| `worldgen-boot` file gz | 43,151 B | 7,279 B | **−35,872 B (−83.1%)** |
| `default-passes` file gz | 178,317 B | 178,271 B | −46 B |
| `layers` chunk count | 4 | 2 (1 main + 1 shared workers) | −2 |
| `core-shared` chunk count | 4 | 1 | −3 |
| `worldgen-shared` chunk count | 8 | 1 (main only) | −7 |
| `worldgen-optin-shared` chunk count | 3 | 0 | −3 |
| `render-boot` static closure gz (5 files) | 264,713 B | 270,692 B | +5,979 B (+2.3%) |
| `sim-boot` static closure gz (8 files) | 234,432 B | 256,643 B | +22,211 B (+9.5%) |
| `worldgen-boot` static closure gz (6 files) | 166,662 B | 179,200 B | +12,538 B (+7.5%) |
| `U(sim-boot, worldgen-boot)` gz | 400,886 B (13 f) | 263,922 B (9 f) | **−136,964 B / −133.8 KiB (−34.2%)** |
| `U(sim, worldgen, start-view, site, world-probe)` gz | 884,164 B (19 f) | 338,262 B (20 f) | **−545,902 B / −533.1 KiB (−61.7%)** |
| `U(sim, sim-lazy, worldgen, start-view, site, world-probe)` gz | 1,084,346 B (22 f) | 506,516 B (28 f) | **−577,830 B / −564.3 KiB (−53.3%)** |
| `U(all 6 cold workers + sim-lazy + default-passes + bridges)` gz | 1,546,914 B (30 f) | 911,070 B (34 f) | **−635,844 B / −620.9 KiB (−41.1%)** |

Per-worker closures tick up slightly (`render-boot` +5.8 KiB, `sim-boot` +21.7 KiB,
`worldgen-boot` +12.2 KiB) because `core-shared` and `worldgen-core-shared` pool across
all 8 workers. On the wire, shared chunks are downloaded once via the HTTP cache (and V8
shares bytecode/script cache across identical URLs), though each worker realm still
instantiates its own module instance.

Production build time: `2.24 s` (unchanged from ~`2.2 s`).

## Checks

- `biome check` on the 5 touched files: clean (0 warnings).
- `tsc --noEmit` on `tsconfig.node.json` and `tsconfig.json`: clean.
- `vitest run --project node vite.config.test.ts dev/worklet-dist.test.ts dev/wgsl-strip.test.ts dev/shared-workers.test.ts`: 25/25 passed.
- Stage 1 `pnpm check --strict --browser=none`: see receipt on PR `#6546`.

## Status

Ready for Stage 1 off-GPU audit. Full `pnpm check --strict`, `tool-bench test:browser`,
and a built-`dist` Metal-3 smoke check wait for a Chromium slot.
