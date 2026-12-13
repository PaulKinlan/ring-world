# Empirical Audit: 176-WASM Load/Compile/Memory-Residency, JS Bundle Parse/Fetch, and 21-Workspace Benchmark Coverage

- **Date:** 2026-12-13
- **Baseline commit:** `origin/main` `49f0dff4a`
- **Decision / Framework:** `docs/decisions/2026-12-13-full-game-benchmark-coverage-and-wasm-lifecycle.md`, `docs/design/70-llm-wasm-decision-framework.md`
- **Related issues:** `#5376`, `#5607`, `#5608`

---

## 1. Executive Summary

An end-to-end empirical audit of all **176 checked-in `.wasm` binaries**, all **990 built production JS chunks** (`apps/web/dist/assets/*.js`), and all **21 monorepo workspaces** (`19` packages + `apps/web` + `apps/collector`) reveals four critical engineering findings:

1. **Per-worker linear-memory residency — not WASM compilation — is the dominant WASM tax:**
   - Compiling and instantiating all `176` `.wasm` modules cold in V8 takes only **`9.70 ms` total** (`0.052 ms` p50, `0.084 ms` p95, `0.072 ms` one-time V8 WASM engine init).
   - However, because `176` isolated modules each allocate private `64 KiB`-aligned linear memory (`631` initial pages = **`39.44 MiB`** single-instance) and fan out across `4× worldgen + sim + render + main + audio` threads with **only `1` of `176`** providing an explicit `dispose()` path, estimated resident linear RAM reaches **`126.19 MiB` on desktop** (**`103.75 MiB`** on statically boot-reachable paths) and **`59.63 MiB` on mobile**!
   - `packages/worldgen` accounts for **`109.38 MiB` (`86.7%`)** of desktop WASM RAM, led by a single `2,431 B` binary (`carve-kernel.wasm`, `96` initial pages = `6.00 MiB` × `6` threads = **`36.00 MiB` desktop / `18.00 MiB` mobile**).
   - **`92` of `176`** `.wasm` modules declare **unbounded linear memory** (`maxPages = null`), and **`65`** call `memory.grow`.
2. **Bundler duplication and JS parse dwarf WASM compile by >10×:**
   - Cryptographic SHA-256 + hidden `.js.map` matching across `apps/web/dist/assets/*.js` proves that **`161` unique shipped `.wasm` binaries** (`468.3 KiB` raw / `624.7 KiB` base64) are emitted as **`519` embedded base64 blobs (`3.44×` duplication)** across Vite's independent ES worker sub-builds, creating **`1,523.3 KiB` (`1.49 MiB`) of pure wasted duplicate base64 JS** (`2.10 MiB` total vs. `624.7 KiB` unique).
   - **`159` of `176`** loaders duplicate their own `decodeBase64` / `B64_LUT` / `atob` decoder (`52` reference `atob()`), and **`8`** decode base64 **eagerly at JS module top-level**.
   - Cold V8 ESM parse (`vm.SourceTextModule`) across all `990` dist JS chunks (`20.15 MiB` raw / `7.49 MiB` gzip-9) costs **`246.5 ms`** (`112.6 ms` total CPU across boot worker graphs alone — `4×` worldgen workers each parsing `545 KiB` `worldgen-boot` + `30` chunks = `17.57 ms` per worker!).
3. **14 checked-in `packages/` `.wasm` modules are completely dead/tree-shaken in `apps/web/dist`:**
   - All `3` `packages/noise` WASM kernels, `4` `packages/audio` kernels (including `worklet/wind-kernel.wasm` and `unified-worklet-kernel.wasm`), `4` `packages/sim` kernels (`ecology`, `rim-ascender`, `soaring`, `survival`), `2` `packages/worldgen` kernels (`caves`, `weather-band`), and `1` `packages/render` kernel (`atmosphere/lut`), plus `1` demo module, have **`0` occurrences** in `apps/web/dist` (both raw blobs and sourcemaps).
4. **Benchmark coverage across the monorepo is only `14.3%` (`3 / 21` workspaces, `4` `.bench.ts` files):**
   - `98.9%` of the repo's **`974,800` runtime TypeScript LOC** across `3,029` files has **zero `.bench.ts` suites** — including `worldgen`, `sim`, `audio`, `render`, `ui`, `apps/web`, `apps/collector`, and all zero-WASM pure-TS packages (`ringspec`, `address`, `content`, `input`, `obs`, `capabilities`, `core`).

---

## 2. Measurement Methodology

- **Runtime:** Node `v26.8.2` (V8), `darwin-arm64`, built production bundle from `pnpm --filter @arcward/web build` (`vite v8.3.8` / Rolldown, `990` JS chunks in `apps/web/dist/assets/`).
- **WASM Binary Section Inspection:** Pure-JS LEB128 section parser inspecting Sections 0–11 (`rawBytes`, `gzip9Bytes`, `base64Bytes`, `SHA-256`, defined vs. imported `WebAssembly.Memory` `initialPages`/`maxPages`/`shared`, imports, exports, tables, code bytes, data segment bytes), plus `.wat` scan for `v128` SIMD and `memory.grow`. Imported sibling memories (`detmath-trig` -> `rem.mem`, `noise-tile` -> `base.mem`) are NOT double-counted in own pages.
- **Ground-Truth Bundle Presence & Thread Fan-Out:** Every `.wasm` module was matched against `apps/web/dist/assets/*.js` via BOTH exact SHA-256 hashes of embedded `AGFzbQE...` blobs AND hidden `.js.map` source paths (catching multi-line/array-joined base64 like `desert-canyon/wasm/bytes.ts`). Static + dynamic import closures from `index.html`, `worldgen-boot`, `sim-boot`, `render-boot`, `net`, and `*worklet*` chunks determined thread fan-out for Desktop (`genWorkerCount(>=8) = 4× worldgen`) vs. Mobile (`genWorkerCount(<=4) = 1× worldgen`).
- **Cold V8 WASM Timing:** `6` fresh isolated Node child processes (3 forward + 3 reverse order to eliminate order/warmup bias), warming one minimal 8-byte `\0asm\1\0\0\0` module first to separate V8 one-time engine init (`0.0715 ms`) from per-module `decodePureJs` + `new WebAssembly.Module` + `new WebAssembly.Instance` medians (`0` instantiation failures across all `176` modules).
- **Cold V8 JS ESM Parse Timing:** `4` fresh isolated `--experimental-vm-modules` child processes (2 forward + 2 reverse) constructing `new vm.SourceTextModule(code)` across all `990` built `apps/web/dist/assets/*.js` chunks.

---

## 3. Package-by-Package Summary of All 176 `.wasm` Modules

| Package | Total `.wasm` | Shipped in `dist` | Dist Blobs (`copies`) | Raw (`KiB`) | Gzip-9 (`KiB`) | Cold Decode (`ms`) | Cold Compile (`ms`) | Cold Inst. (`ms`) | Cold Total (`ms`) | Own Initial Pages | 1× Linear (`MiB`) | Desktop Res. (`MiB`) | Mobile Res. (`MiB`) | Unbounded `max` | `memory.grow` | SIMD `v128` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `packages/worldgen` | 71 | 69 | 378 | 225.0 | 118.5 | 0.53 | 2.40 | 1.24 | 4.18 | 364 | 22.75 | **109.38** | **43.94** | 44 | 33 | 2 |
| `packages/render` | 29 | 28 | 28 | 73.3 | 40.1 | 0.14 | 0.79 | 0.48 | 1.42 | 167 | 10.44 | **9.69** | **9.69** | 15 | 4 | 2 |
| `packages/audio` | 41 | 37 | 40 | 107.0 | 58.3 | 0.36 | 1.17 | 0.61 | 2.14 | 43 | 2.69 | 2.38 | 2.38 | 19 | 18 | 0 |
| `packages/detmath` | 4 | 4 | 32 | 10.1 | 5.3 | 0.02 | 0.11 | 0.06 | 0.19 | 6 | 0.38 | 2.38 | 1.25 | 3 | 0 | 0 |
| `packages/sim` | 26 | 22 | 38 | 74.9 | 41.7 | 0.13 | 0.85 | 0.46 | 1.43 | 39 | 2.44 | 2.13 | 2.13 | 8 | 10 | 2 |
| `packages/light` | 1 | 1 | 3 | 4.0 | 2.3 | 0.01 | 0.04 | 0.02 | 0.07 | 2 | 0.13 | 0.25 | 0.25 | 1 | 0 | 0 |
| `packages/noise` | 3 | 0 | 0 | 9.3 | 4.5 | 0.02 | 0.10 | 0.04 | 0.15 | 8 | 0.50 | 0.00 | 0.00 | 1 | 0 | 2 |
| `demos/terminator-weather-lab` | 1 | 0 | 0 | 0.5 | 0.4 | 0.02 | 0.07 | 0.03 | 0.12 | 2 | 0.13 | 0.00 | 0.00 | 1 | 0 | 0 |
| **TOTAL** | **176** | **161** | **519** | **504.1** | **271.2** | **1.23** | **5.53** | **2.94** | **9.70** | **631** | **39.44** | **126.19** | **59.63** | **92** | **65** | **8** |

### Residency Class Distribution (`176` Modules)

| Residency Class | Count | Desktop Linear RAM (`MiB`) | Notes |
| --- | ---: | ---: | --- |
| `eager-boot-resident` (static boot/worker reachability, singleton forever) | **73** | **103.75** | `0` compile at top-level, but all `73` sit on cold-boot static worker graphs and stay pinned once first tile/frame runs |
| `lazy-resident` (dynamic feature/pass/biome singleton forever) | **83** | **22.13** | Never freed after feature/province/pass activation |
| `lazy-module-per-voice-instance` (cached `Module`, per-voice `Instance`) | **4** | **0.31** | `audio/{chimes,music,soundscape/reverb,stings}` (`1–2` pages per active voice) |
| `ephemeral/disposable` (explicit non-test `dispose*Wasm` frees memory) | **1** | **0.00** (transient) | `packages/audio/src/footsteps/wasm/footsteps-kernel.wasm` — the **only** disposable module in the repo |
| `tree-shaken-unused` (zero occurrences in `apps/web/dist`) | **14** | **0.00** | Maintained in git/tests, never shipped in web production |
| `demo-only` | **1** | **0.00** | `demos/terminator-weather-lab/terminator.wasm` |

### Cold Timing Percentiles Across All `176` Modules

- One-time V8 WASM engine init (8-byte empty module): **`0.0715 ms`**
- Pure-JS base64 decode: sum **`1.226 ms`**, p50 **`0.0052 ms`**, p95 **`0.0180 ms`**, max **`0.0739 ms`**
- `new WebAssembly.Module`: sum **`5.528 ms`**, p50 **`0.0300 ms`**, p95 **`0.0466 ms`**, max **`0.0671 ms`**
- `new WebAssembly.Instance`: sum **`2.942 ms`**, p50 **`0.0158 ms`**, p95 **`0.0234 ms`**, max **`0.0376 ms`**
- **Total cold decode + compile + instantiate:** sum **`9.696 ms`**, p50 **`0.0520 ms`**, p95 **`0.0839 ms`**, max **`0.1489 ms`**

---

## 4. Top 25 Heaviest / Most Duplicated / Lowest-ROI WASM Offenders

### 4.1 Top 25 by Estimated Desktop Resident Linear RAM

| # | Module | Raw (`B`) | Pages (`init/max`) | 1× (`KiB`) | Desktop Threads | Desktop (`MiB`) | Mobile (`MiB`) | Cold (`ms`) | Dist Copies | Residency | Concrete Recommendation |
| ---: | --- | ---: | --- | ---: | --- | ---: | ---: | ---: | ---: | --- | --- |
| 1 | `worldgen/src/water/carve/wasm/carve-kernel.wasm` | 2,431 | `96 / 512` | 6,144 | `6` (`4×wg+sim+rnd`) | **36.00** | **18.00** | 0.061 | 8 | `eager-boot-resident` | **#1 priority:** make disposable after province prep & isolate from `sim`/`render` -> save `30–36 MiB` |
| 2 | `worldgen/src/transit/wasm/transit-kernel.wasm` | 2,543 | `16 / unb` | 1,024 | `5` (`4×wg+sim`) | **5.00** | 2.00 | 0.053 | 2 | `eager-boot-resident` | Bound `maxPages`, make disposable after transit lattice init (`1` call/ring) |
| 3 | `worldgen/src/life/placement/wasm/pass2-batch/pass2-prep-prov.wasm` | 3,490 | `16 / unb` | 1,024 | `4` (`4×wg`) | **4.00** | 1.00 | 0.057 | 2 | `eager-boot-resident` | Consolidate linear memory with #6, #7, #13 into one shared `16`-page scratch arena -> save `8.5 MiB` |
| 4 | `worldgen/src/climate/wasm/climate-kernel.wasm` | 3,980 | `9 / unb` | 576 | `6` (`4×wg+sim+rnd`) | **3.38** | 1.69 | 0.073 | 8 | `eager-boot-resident` | Bound `maxPages`; audit why `render` pulls climate WASM; deduplicate `layers-*` chunks |
| 5 | `worldgen/src/water/carve/tile-wasm/tile-seg-kernel.wasm` | 3,318 | `9 / 9` | 576 | `6` (`4×wg+sim+rnd`) | **3.38** | 1.69 | 0.058 | 8 | `eager-boot-resident` | Only `worldgen` rasterizes tiles — strip from `sim`/`render` workers -> save `1.13 MiB` |
| 6 | `worldgen/src/life/placement/wasm/pass2-batch/pass2-noise-single.wasm` | 3,818 | `13 / unb` | 832 | `4` (`4×wg`) | **3.25** | 0.81 | 0.069 | 2 | `eager-boot-resident` | Share `pass2-batch` arena with #3/#7/#13 + bound `maxPages` (`SIMD` keep) |
| 7 | `worldgen/src/life/placement/wasm/pass2-batch/pass2-noise-dual.wasm` | 4,083 | `13 / unb` | 832 | `4` (`4×wg`) | **3.25** | 0.81 | 0.063 | 2 | `eager-boot-resident` | Share `pass2-batch` arena with #3/#6/#13 + bound `maxPages` (`SIMD` keep) |
| 8 | `worldgen/src/overview/plants/wasm/plants-kernel.wasm` | 1,943 | `12 / unb` | 768 | `4` (`4×wg-lazy`) | **3.00** | 0.75 | 0.042 | 1 | `lazy-resident` | Runs once per overview bake — make `ephemeral/disposable` + bound `maxPages` -> save `3.00 MiB` |
| 9 | `worldgen/src/volume/wasm/volume-kernel.wasm` | 2,261 | `8 / unb` | 512 | `5` (`4×wg+sim`) | **2.50** | 1.00 | 0.058 | 3 | `eager-boot-resident` | Bound `maxPages`; share scratch memory with `base-kernel.wasm` |
| 10 | `worldgen/src/ecology/wasm/ecology-step-kernel.wasm` | 2,645 | `8 / unb` | 512 | `5` (`4×wg+sim`) | **2.50** | 1.00 | 0.051 | 3 | `eager-boot-resident` | Only `sim` steps ecology — keep out of `4× worldgen` workers -> save `2.00 MiB` |
| 11 | `worldgen/src/life/wasm/life-pass2-kernel.wasm` | 4,087 | `9 / unb` | 576 | `4` (`4×wg`) | **2.25** | 0.56 | 0.067 | 2 | `eager-boot-resident` | Bound `maxPages`; check overlap with `pass2-batch` |
| 12 | `worldgen/src/generators/overview-wasm/cylinder-overview-kernel.wasm` | 3,874 | `6 / unb` | 384 | `6` (`4×wg+sim+rnd`) | **2.25** | 1.13 | 0.056 | 8 | `eager-boot-resident` | `54×` compute win (`WAT_KEEP`), but disposable after overview & keep out of `sim`/`render` -> save `2.25 MiB` |
| 13 | `worldgen/src/life/placement/wasm/pass2-batch/pass2-filter-emit.wasm` | 4,013 | `8 / unb` | 512 | `4` (`4×wg`) | **2.00** | 0.50 | 0.062 | 2 | `eager-boot-resident` | Share `pass2-batch` arena with #3/#6/#7 + bound `maxPages` |
| 14 | `worldgen/src/ecology/migration-wasm/migration-kernel.wasm` | 3,720 | `6 / 6` | 384 | `5` (`4×wg+sim`) | **1.88** | 0.75 | 0.058 | 2 | `eager-boot-resident` | Runs only during migration init — disposable or `sim`-only -> save `1.50 MiB` |
| 15 | `worldgen/src/ecology/init-wasm/ecology-init-kernel.wasm` | 3,054 | `6 / 8` | 384 | `5` (`4×wg+sim`) | **1.88** | 0.75 | 0.058 | 3 | `eager-boot-resident` | One-shot `createEcologyGrid` init — make `ephemeral/disposable` -> save `1.88 MiB` |
| 16 | `render/src/models/wasm/cull-pack-kernel.wasm` | 1,863 | `27 / 27` | 1,728 | `1` (`render`) | **1.69** | 1.69 | 0.042 | 1 | `lazy-resident` | Hot per-frame model cull/pack (bounded `27/27`, `1` thread); benchmark vs pure-TS & track in `bench-render-cpu-suite` |
| 17 | `worldgen/src/features/wasm/features-grid-kernel.wasm` | 3,543 | `5 / unb` | 320 | `5` (`4×wg+sim`) | **1.56** | 0.63 | 0.051 | 5 | `eager-boot-resident` | Bound `maxPages`; share scratch with `features-probe-kernel` |
| 18 | `worldgen/src/water/wasm/water-ground-kernel.wasm` | 3,802 | `4 / unb` | 256 | `6` (`4×wg+sim+rnd`) | **1.50** | 0.75 | 0.132 | 8 | `eager-boot-resident` | Hot path (`WAT_KEEP`), bound `maxPages` + deduplicate `8×` dist copy |
| 19 | `worldgen/src/water/carve/tile-wasm/tile-gully-lake-kernel.wasm` | 3,994 | `4 / 4` | 256 | `6` (`4×wg+sim+rnd`) | **1.50** | 0.75 | 0.067 | 8 | `eager-boot-resident` | `worldgen`-only tile rasterizer — strip from `sim`/`render` + deduplicate `8×` copy |
| 20 | `worldgen/src/terrain/wasm/terrain-kernel.wasm` | 3,908 | `4 / unb` | 256 | `6` (`4×wg+sim+rnd`) | **1.50** | 0.75 | 0.056 | 8 | `eager-boot-resident` | Core tile generator (`WAT_KEEP`), bound `maxPages` + deduplicate `8×` copy |
| 21 | `render/src/world-markings/wasm/atlas-kernel.wasm` | 3,684 | `22 / unb` | 1,408 | `1` (`render`) | **1.38** | 1.38 | 0.053 | 1 | `lazy-resident` | One-shot atlas generator — make `ephemeral/disposable` + bound `maxPages` -> save `1.38 MiB` |
| 22 | `worldgen/src/telescope/wasm/telescope-base-kernel.wasm` | 3,656 | `5 / unb` | 320 | `4` (`4×wg`) | **1.25** | 0.31 | 0.060 | 3 | `eager-boot-resident` | `23.5×` win (`WAT_KEEP`), bound `maxPages` & move off boot graph to telescope worker |
| 23 | `worldgen/src/life/shapes/wasm/shapes-kernel.wasm` | 4,001 | `4 / unb` | 256 | `4` (`4×wg`) | **1.00** | 0.25 | 0.058 | 1 | `eager-boot-resident` | Bound `maxPages`; share scratch arena with `frond-kernel` (#25) |
| 24 | `render/src/building/wasm/building-kernel.wasm` | 2,986 | `16 / unb` | 1,024 | `1` (`render`) | **1.00** | 1.00 | 0.058 | 1 | `lazy-resident` | Only runs when player builds — bound `maxPages` & dispose when idle |
| 25 | `worldgen/src/life/shapes/wasm/frond-kernel.wasm` | 3,130 | `4 / unb` | 256 | `4` (`4×wg`) | **1.00** | 0.25 | 0.054 | 1 | `eager-boot-resident` | Bound `maxPages`; share scratch arena with `shapes-kernel` (#23) |

### 4.2 Additional High-Bloat / Low-ROI / Structural Offenders

- **Extreme RAM-to-code bloat micro-kernels:**
  - `packages/worldgen/src/features/probe-wasm/probe-waterfall-kernel.wasm`: **`230 B`** bytecode reserving `2` pages (`128 KiB`) × `5` threads = **`640 KiB`** (`2,849×` RAM-to-code ratio, duplicated `5×` in dist!) -> candidate for `JS_WINS_REVERT` or merging into `features-probe-kernel.wasm`.
  - `packages/render/src/models/glb-wasm/glb-kernel.wasm`: **`979 B`** bytecode reserving **`16` pages (`1.00 MiB`)** permanently in `render` (`1,071×` RAM-to-code ratio) for cold GLB parsing -> make disposable or evaluate pure-TS.
  - `packages/render/src/inscriptions/wasm/atlas-kernel.wasm`: **`1,584 B`** bytecode reserving **`8` pages (`512 KiB`)** permanently for a one-shot inscription atlas -> make disposable.
  - `packages/render/src/ambient/wasm/horizon-kernel.wasm` (`663 B`, `128 KiB`), `packages/worldgen/src/life/tree-of-life/wasm/assemblage-kernel.wasm` (`685 B`, `320 KiB` across `5` threads), `packages/sim/src/atlas/wasm/atlas-kernel.wasm` (`1,750 B`, `pureTsMs = 3.34 µs` vs `wasmMs = 0.39 µs` — takes ~20+ calls just to pay back `0.06 ms` compile while eagerly decoding at top-level!).
- **Top Bundler Duplication Offenders (`86` duplicated modules, `1,523.3 KiB` raw JS base64 waste):**
  - `desert-dunes-kernel.wasm` (`16` dist copies across `desert-dunes-v1-*`, `terraced-garden-v1-*`, `worldgen-shared-*`), `obsidian-steppes-kernel.wasm` (`15` copies), `sea-stacks-kernel.wasm` (`15` copies), and `15+` biome/core kernels (`fist-of-god`, `karst-towers`, `braided-delta`, `salt-flats`, `tile-gully-lake`, `climate`, `archipelago`, `cloud-forest`, `volcanic-caldera`, `terrain`, `context`, `cylinder-overview`, `water-ground`, `carve-kernel`, `mesa-buttes`, `badlands-hoodoos`) each duplicated **`8×`** (`33–37 KiB` wasted raw JS base64 *each*!).
- **8 Eager Top-Level Base64 Decoders** (decoding on JS module import before any call):
  - `packages/audio/src/stings/wasm/sting-kernel.wasm`
  - `packages/render/src/migration-flocks/wasm/flocks-kernel.wasm`
  - `packages/sim/src/artifacts/wasm/artifacts-kernel.wasm`
  - `packages/sim/src/atlas/wasm/atlas-kernel.wasm`
  - `packages/sim/src/coriolis-hops/wasm/coriolis-hops-kernel.wasm`
  - `packages/sim/src/echo-stones/wasm/echo-stones-kernel.wasm`
  - `packages/sim/src/rim-ascender/wasm/rim-ascender-kernel.wasm` (also tree-shaken in dist)
  - `packages/sim/src/soaring/wasm/soaring-kernel.wasm` (also tree-shaken in dist)
- **14 Tree-Shaken / Unshipped `packages/` `.wasm` Modules (`0` dist references):**
  - `packages/noise/wasm/{noise-fractal,noise-tile,noise-warp}.wasm` (`3` modules, `9.3 KiB`, `8` pages)
  - `packages/audio/src/{rim-ascender,salar-saltflats,unified-worklet,worklet/wind}` (`4` modules, `9.5 KiB`, `5` pages)
  - `packages/sim/src/{ecology,rim-ascender,soaring,survival}` (`4` modules, `11.3 KiB`, `5` pages)
  - `packages/worldgen/src/{caves,weather/weather-band}` (`2` modules, `3.6 KiB`, `10` pages)
  - `packages/render/src/atmosphere/wasm/lut-kernel.wasm` (`1` module, `1.5 KiB`, `12` pages)

---

## 5. JS Bundle Fetch / Parse / Compile & Cold-Boot Worker Graph Audit

Measured on fresh production build (`pnpm --filter @arcward/web build`, `990` JS chunks in `apps/web/dist/assets/`):

| Runtime Graph / Worker Entry | Chunks | Raw (`KiB`) | Gzip-9 (`KiB`) | Cold V8 ESM Parse (`ms`) | Embedded `.wasm` Count |
| --- | ---: | ---: | ---: | ---: | ---: |
| **All `apps/web/dist/assets/*.js`** | **990** | **20,148.05** | **7,493.43** | **246.49** | **161** (`519` blobs) |
| `index.html` eager static + `<link rel="modulepreload">` | 12 | 409.74 | 130.24 | 6.72 | 1 |
| `worldgen` worker static boot (`1×` worker; `4×` on desktop) | 30 | 1,302.96 | 497.96 | 17.57 (`70.26` ×4) | 53 |
| `sim` worker static boot (`1×`) | 24 | 937.29 | 361.68 | 12.29 | 42 |
| `render` worker static boot (`1×`) | 28 | 1,245.38 | 431.10 | 13.41 | 28 |
| `net` worker static boot (`1×`) | 2 | 96.76 | 28.75 | 1.28 | 0 |
| `audio` worklets static (`34` worklet chunks) | 34 | 652.00 | 268.28 | 8.63 | 35 |
| **Desktop Cold-Boot Worker Parse Sum** (`main + 4×wg + sim + rnd + net + audio`) | — | — | — | **112.59 ms CPU** | — |

### Top 10 Slowest-to-Parse JS Chunks in `apps/web/dist/assets/`

| # | Chunk | Cold Parse (`ms`) | Raw (`KiB`) | Gzip-9 (`KiB`) | Embedded `.wasm` Count |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | `worldgen-boot-C14iZouM.js` | **6.32** | 545.1 | 204.6 | **28** |
| 2 | `world-probe-worldgen-boot-Bn3xbbW6.js` | **4.70** | 414.7 | 153.2 | **19** |
| 3 | `patch-worker-boot-Kg7rkfer.js` | **3.95** | 340.1 | 131.1 | **19** |
| 4 | `start-view-worker-TFQ7Rr2i.js` | **3.37** | 298.6 | 113.8 | **14** |
| 5 | `layout-CE66an79.js` | **2.65** | 113.0 | 40.9 | 1 |
| 6 | `render-boot-BOqqdLb4.js` | **2.43** | 220.1 | 73.9 | 3 |
| 7 | `pass-C7yUBH5G.js` | **2.07** | 418.2 | 120.0 | 0 |
| 8 | `layers-9WTPa8oT.js` | **1.97** | 171.6 | 67.3 | **10** |
| 9 | `configure-D2JFjZrQ.js` | **1.92** | 189.1 | 48.3 | 0 |
| 10 | `layers-BmzgUWF7.js` | **1.85** | 174.9 | 68.7 | **10** |

**Key observation linking `#5607` and WASM:** Notice that the **top 4 slowest-parsing JS chunks in the entire app** (`worldgen-boot`, `world-probe-worldgen-boot`, `patch-worker-boot`, `start-view-worker`) are all separate Vite ES worker bundles re-inlining `14–28` WASM base64 strings each, while `layers-*.js` is emitted `4` separate times (`145–175 KiB` each, `8–10` WASM strings each)! Eliminating base64 worker duplication directly attacks BOTH `#5607`'s module waterfall and cold worker JS parse latency.

---

## 6. Complete 21-Workspace Benchmark Coverage Matrix (`19 packages/*` + `2 apps/*`)

| Workspace | Package Name | Layer | Runtime TS Files | Runtime LOC | `.bench.ts` Files | `bench` Script | Perf/Budget Tests | `.wasm` (Total / Shipped) | Desktop WASM RAM (`MiB`) | Wave 38 Target Task |
| --- | --- | ---: | ---: | ---: | ---: | :---: | ---: | ---: | ---: | --- |
| `packages/core` | `@arcward/core` | 0 | 32 | 3,655 | 0 | no | 0 | 0 / 0 | 0.00 | Pure-TS ring/coord math covered via `bench-math-light-ringspec-suite` (core stays contract-isolated) |
| `packages/perfkit` | `@arcward/perfkit` | 0 | 2 | 174 | 0 | no | 1 | 0 / 0 | 0.00 | Test utility |
| `packages/testkit` | `@arcward/testkit` | 0 | 6 | 1,877 | 0 | no | 0 | 0 / 0 | 0.00 | Test utility |
| `packages/detmath` | `@arcward/detmath` | 1 | 20 | 2,347 | **2** | **YES** | 0 | 4 / 4 | 2.38 | `bench-math-light-ringspec-suite` (add lifecycle/residency) |
| `packages/rng` | `@arcward/rng` | 1 | 7 | 371 | **1** | **YES** | 0 | 0 / 0 | 0.00 | `bench-math-light-ringspec-suite` (pure-TS baseline) |
| `packages/address` | `@arcward/address` | 2 | 9 | 1,095 | 0 | no | 0 | 0 / 0 | 0.00 | `bench-math-light-ringspec-suite` (pure-TS URL/coord parse) |
| `packages/content` | `@arcward/content` | 2 | 13 | 1,796 | 0 | no | 0 | 0 / 0 | 0.00 | `bench-math-light-ringspec-suite` (pure-TS manifest/seed lookup) |
| `packages/noise` | `@arcward/noise` | 2 | 6 | 1,982 | **1** | **YES** | 0 | 3 / 0 | 0.00 | `bench-math-light-ringspec-suite` (pure-TS vs dead WASM audit) |
| `packages/obs` | `@arcward/obs` | 3 | 17 | 3,304 | 0 | no | 0 | 0 / 0 | 0.00 | `bench-platform-packages-suite` (pure-TS histograms/spans) |
| `packages/ringspec` | `@arcward/ringspec` | 3 | 8 | 1,194 | 0 | no | 0 | 0 / 0 | 0.00 | `bench-math-light-ringspec-suite` (pure-TS physics/spec derive) |
| `packages/transport` | `@arcward/transport` | 3 | 17 | 3,364 | 0 | **YES** | 0 | 0 / 0 | 0.00 | `bench-platform-packages-suite` (add `.bench.ts` codec/SAB) |
| `packages/capabilities` | `@arcward/capabilities` | 4 | 5 | 641 | 0 | no | 0 | 0 / 0 | 0.00 | `bench-platform-packages-suite` (pure-TS registry/search) |
| `packages/light` | `@arcward/light` | 4 | 26 | 5,244 | 0 | no | 0 | 1 / 1 | 0.25 | `bench-math-light-ringspec-suite` (pure-TS vs `light-kernel`) |
| `packages/worldgen` | `@arcward/worldgen` | 4 | 343 | 100,110 | 0 | no | 5 | **71 / 69** | **109.38** | `bench-worldgen-suite` + `perf-wasm-residency-and-consolidation` |
| `packages/audio` | `@arcward/audio` | 5 | 315 | 72,030 | 0 | no | 0 | **41 / 37** | 2.38 | `bench-audio-suite` |
| `packages/input` | `@arcward/input` | 5 | 15 | 3,888 | 0 | no | 0 | 0 / 0 | 0.00 | `bench-platform-packages-suite` (pure-TS bindings/frames) |
| `packages/sim` | `@arcward/sim` | 5 | 298 | 79,530 | 0 | no | 0 | **26 / 22** | 2.13 | `bench-sim-suite` + `perf-wasm-residency-and-consolidation` |
| `packages/render` | `@arcward/render` | 6 | 649 | 287,500 | 0 | no | 0 | **29 / 28** | **9.69** | `bench-render-cpu-suite` + `perf-wasm-residency-and-consolidation` |
| `packages/ui` | `@arcward/ui` | 6 | 184 | 62,208 | 0 | no | 4 | 0 / 0 | 0.00 | `bench-platform-packages-suite` (pure-TS HUD/layout/diff) |
| `apps/collector` | `@arcward/collector` | 7 | 99 | 35,212 | 0 | no | 1 | 0 / 0 | 0.00 | `bench-collector-edge-do-mcp` (pure-TS `workerd` edge/DO/MCP) |
| `apps/web` | `@arcward/web` | 7 | 958 | 307,278 | 0 | no | 17 | 0 / 0 | 0.00 | `bench-web-boot-parse-fetch` (boot/parse/fetch/OPFS/SW) |
| **TOTAL (21 Workspaces)** | — | — | **3,029** | **974,800** | **4** (`3/21`) | **4 / 21** | **28** | **175 / 161** | **126.19** | **10 Disjoint Wave 38 Tasks (Ready Immediately)** |

*(Plus `1` demo binary in `demos/terminator-weather-lab/terminator.wasm` -> `176` `.wasm` files total across the repository.)*
