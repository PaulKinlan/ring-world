# 2026-12-13 — Web Boot Parse/Fetch, Worker Cold-Boot, OPFS/SW & WASM Residency Lifecycle Benchmark (`Closes #5643`)

- **Agent:** `[antigravity gemini-4-hydrogen]` (`render-taa`)
- **Branch:** `antigravity/bench-5643-web-boot-parse-fetch` (from `origin/main` at `011d4b8da`)
- **Owned Scope:** `apps/web/src/bench/{wasm-residency-snapshot.ts,boot-lifecycle.test.ts,boot-lifecycle.bench.ts}`, `apps/web/package.json` (`"bench:lifecycle"`), and this log (`0` edits to `vite.config.ts`, runtime app boot code, `pnpm-lock.yaml`, or `packages/*`).

## Deliverables

1. **`apps/web/src/bench/wasm-residency-snapshot.ts`:**
   - Pure-TS (`0` DOM globals, `0` `@types/node` dependencies via `process.getBuiltinModule`) chunk-graph analyzer & `WebBootLifecycleSnapshot` emitter.
   - Parses minified & unminified static ESM (`import`/`export ... from` + side-effect `import '...'`) vs dynamic `import('...')` edges (`extractEsModuleImports`), computes cycle-safe transitive static closures (`computeStaticClosure`), extracts embedded base64 WASM blobs (`AGFzbQE...`), computes SHA-256 deduplication (`duplicationFactor`, `wastedBase64Bytes`, `wastedRawBytes`), gzip-9 byte size, and cold V8 ESM parse (`vm.SourceTextModule` / `vm.Script`) across `index`, `worldgen`, `sim`, `render`, `net`, and `audio` graphs.
   - Gracefully returns `builtDistPresent: false` when `dist/` is absent.
2. **`apps/web/src/bench/boot-lifecycle.test.ts`:**
   - Deterministic Node unit tests (`4/4 PASS` in `23 ms`, `0` skipped, `0` raw `performance.now()`, `0` reliance on pre-built `dist/`).
3. **`apps/web/src/bench/boot-lifecycle.bench.ts` & `apps/web/package.json` (`"bench:lifecycle"`):**
   - Node-only (`--project "node (bench)"`, `--experimental-vm-modules`, `0` Chromium) benchmark suite completing in `6.30 s`.

## Baseline Measurements (`origin/main` `011d4b8da`, `apps/web/dist/`)

- **Production JS & WASM Footprint (`1,074` JS chunks, `20,342.0 KiB` raw / `7,585.4 KiB` gzip-9):**
  - `totalColdParseMs`: **`224.895 ms`** (`workerColdParseMsSum`: **`32.845 ms`**)
  - `wasmDuplication`: **`160` unique hashes**, **`518` total blobs** -> **`3.238x`** duplication factor (**`1,523.3 KiB` wasted base64** / **`1,142.1 KiB` wasted raw WASM**)
  - `graph[index]` (`assets/main-GP3oBdM2.js`, `39` chunks): `283.7 KiB` raw (`106.3 KiB` gzip-9), `1` WASM (`1u`), `4.510 ms` snapshot / `4.3832 ms` mean cold V8 ESM parse
  - `graph[worldgen]` (`assets/worldgen-boot-HJN0k3O3.js`, `3` chunks): `580.6 KiB` raw (`220.8 KiB` gzip-9), `32` WASMs (`32u`), `6.621 ms` / `6.4100 ms` mean
  - `graph[sim]` (`assets/sim-boot-OOMNLhPy.js`, `24` chunks): `938.3 KiB` raw (`362.0 KiB` gzip-9), `42` WASMs (`42u`), `11.855 ms` / `11.4751 ms` mean
  - `graph[render]` (`assets/render-boot-Brw-xHdf.js`, `28` chunks): `1,247.4 KiB` raw (`431.9 KiB` gzip-9), `28` WASMs (`28u`), `12.745 ms` / `12.1590 ms` mean
  - `graph[net]` (`assets/net-C8pPAn2a.js`, `1` chunk): `110.6 KiB` raw (`32.5 KiB` gzip-9), `0` WASMs, `1.412 ms`
  - `graph[audio]` (`assets/worklet-1iEvifjT.js`, `1` chunk): `16.9 KiB` raw (`6.8 KiB` gzip-9), `1` WASM (`1u`), `0.212 ms`
- **Runtime Microbenchmarks (Node):**
  - `formatTileCacheKey`: `3,684,043 ops/s` (`0.0003 ms` mean)
  - `OPFS put + LRU rotation (22 KiB)`: `23,037 ops/s` (`0.0450 ms` mean)
  - `OPFS get hit (22 KiB + CRC32)`: `22,335 ops/s` (`15.252 us` p50 isolated)
  - `OPFS get miss`: `22,687 ops/s`
  - `Service Worker classify (7 paths + 3 FetchEvents)`: `109,970 ops/s` (`9.099 us` p50)
  - `SPA ring-hop address parse/format + effectiveFlags + detmath seed`: `233,824 ops/s` (`4.009 us` p50)

## Verification

- `pnpm --filter @arcward/web build && pnpm --filter @arcward/web run bench:lifecycle`: PASS in `6.30 s` (`3/3` bench suites).
- `pnpm --filter @arcward/web exec vitest run --project node src/bench/boot-lifecycle.test.ts`: `4/4 PASS` in `23 ms`.
- `TURBO_FORCE=true pnpm check --strict --browser=none`: run after commit (recorded on PR).
