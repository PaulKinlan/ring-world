# Performance Log — Scenery Wave 4: Race-Free Lazy Boot for 25 Dormant-at-Spawn Passes (`#5009`)

- **Date:** 2026-12-11
- **Issue:** Closes `#5009` (final Wave 4 of scenery boot/frame-budget optimization following Wave 1–3 `#5244`/`#5275`)
- **Branch:** `antigravity/perf-5009-scenery-w4-lazy-boot`
- **Owner:** `@render-terrain` (`gemini-4-neon-high`)

## Summary

Applied race-free lazy GPU pipeline compilation (`init()` stores device/ring and compiles `0` shader modules, `0` render pipelines, and `0` GPU buffers; `warmupGpu()` pre-compiles asynchronously with `Promise.all` for multi-pipeline passes; `encode()` runs every cheap fast-skip gate first and compiles synchronously on the first active frame) to **25 dormant-at-spawn scenery passes** that draw `0` pixels on default clear daytime `great-arch` spawn.

## Boot Pipeline & Resource Reduction (Default `great-arch` Daytime Spawn)

Measured across all `51` `SCENERY_DEFAULT_FLAGS` passes via the mock-GPU boot audit on `great-archipelago-v1` (`condition: 'pristine'`, `atmosphere.density = 1`, `timeS = 36_000`):

| Metric (Default `great-arch` Daytime Boot) | Pre-Wave-3 | Post-Wave-3 (`a28b1a558`) | Post-Wave-4 (This PR) | Wave 4 Delta | Cumulative vs Pre-Wave-3 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Lazy-boot scenery passes (`0` boot pipelines) | `0` | `5` | **`30`** | **`+25`** | **`+30`** |
| Boot GPU render pipelines compiled | `77` | `66` | **`24`** | **`-42` (`-63.6%`)** | **`-53` (`-68.8%`)** |
| Boot WGSL shader modules compiled | `51` | `46` | **`21`** | **`-25` (`-54.3%`)** | **`-30` (`-58.8%`)** |
| Boot GPU buffers allocated by Wave 4 passes | `33` | `33` | **`0`** | **`-33` (`-100%`)** | **`-33` (`-100%`)** |

## 25 Passes Converted in Wave 4

### Batch 1 — Night / Deep-Sky / Eclipse (`6` passes: `-10` pipelines, `-6` shaders, `-7` buffers)
- `airglow-limb` (`2` pipelines, `1` shader, `1` buffer)
- `arch-earthshine` (`2` pipelines, `1` shader, `1` buffer)
- `galactic-band` (`1` pipeline, `1` shader, `1` buffer)
- `gegenschein` (`2` pipelines, `1` shader, `1` buffer)
- `lunar-moonbow` (`2` pipelines, `1` shader, `1` buffer)
- `sea-phosphor` (`1` pipeline, `1` shader, `2` buffers)

### Batch 2 — Twilight / Dawn / Dusk (`7` passes: `-13` pipelines, `-7` shaders, `-8` buffers)
- `anticrepuscular-rays` (`2` pipelines, `1` shader, `1` buffer)
- `green-flash` (`2` pipelines, `1` shader, `1` buffer)
- `nacreous-clouds` (`2` pipelines, `1` shader, `1` buffer)
- `noctilucent-clouds` (`2` pipelines, `1` shader, `1` buffer)
- `summit-alpenglow` (`1` pipeline, `1` shader, `2` buffers)
- `twilight-arch` (`2` pipelines, `1` shader, `1` buffer)
- `valley-mist` (`2` pipelines, `1` shader, `1` buffer)

### Batch 3 — Weather / Storm / Rare Optical (`6` passes: `-13` pipelines, `-6` shaders, `-6` buffers)
- `cloud-glory` (`2` pipelines, `1` shader, `1` buffer)
- `halo-sundogs` (`2` pipelines, `1` shader, `1` buffer)
- `parhelic-circle` (`2` pipelines, `1` shader, `1` buffer)
- `sky-rainbow` (`2` pipelines, `1` shader, `1` buffer)
- `sun-pillars` (`3` pipelines, `1` shader, `1` buffer)
- `upper-sprites` (`2` pipelines, `1` shader, `1` buffer)

### Batch 4 — Volcanic & Polar / Glacial (`6` passes: `-6` pipelines, `-6` shaders, `-12` buffers)
- `brash-ice` (`1` pipeline, `1` shader, `2` buffers)
- `diamond-dust` (`1` pipeline, `1` shader, `2` buffers)
- `glacier-calving` (`1` pipeline, `1` shader, `2` buffers)
- `iceberg-drift` (`1` pipeline, `1` shader, `2` buffers)
- `sea-smoke` (`1` pipeline, `1` shader, `2` buffers)
- `volcanic-embers` (`1` pipeline, `1` shader, `2` buffers)

*(Note: The `10` remaining dormant terrain/water-coupled daytime passes — `banner-clouds`, `blossom-drift`, `cliff-spray`, `coastal-surf`, `gorge-spraybows`, `lagoon-shafts`, `langmuir-foam`, `river-rapids`, `sun-glitter`, `water-caustics` — activate locally on daytime `great-arch` whenever terrain/water samplers find matching features, and the `11` always-visible daytime sky/terrain passes compile `14` pipelines.)*

## Concurrency & Leak-Safety Invariants

Every converted pass enforces:
1. **Stale-completion guard:** Async `#compileGpuResources()` checks `isStale = () => token !== this.#initToken || this.#destroyed || this.#pipeline !== null` (or the pass's canonical ready handle) after every `await` and immediately after creating any `GPUBuffer`, calling `safeDestroy` on any stale buffer so concurrent `warmupGpu()` + sync `encode()` or mid-warmup `destroy()` leaks **`0`** `GPUBuffer`s.
2. **Error isolation:** Async `catch` blocks only clean up if `token === this.#initToken && !this.#pipeline`, preventing a failed async compile from clobbering an active synchronous pipeline.
3. **Sync fallback safety:** `encode()` checks all cheap skip gates first, calls `#compileGpuResourcesSync(device)` on the first active frame when `typeof device.createRenderPipeline === 'function'`, and gracefully kicks off `void this.warmupGpu()` if a mock/host device only implements `createRenderPipelineAsync`.

## Verification

- **Unit & Concurrency Regression Suites (`--repeats 3`):**
  - `packages/render/src/frame/cell-cache.test.ts` + all `25` Wave 4 `pass.test.ts` files: **`26/26` files, `164/164` tests × 3 repeats (`492` runs) PASS in `638 ms`**.
  - Centralized Wave 4 regression test in `packages/render/src/frame/cell-cache.test.ts` proves for all `25/25` passes:
    - `0` shaders, `0` pipelines, `0` buffers created during `init(device, greatArch)`
    - `0` shaders, `0` pipelines, `0` buffers, `0` draws on clear daytime `great-arch` `encode()`
    - Concurrent `warmupGpu()` + active sync `encode()` compiles cleanly once, draws `1`, creates `0` duplicate buffers on stale `warmupGpu()` resolution, and frees `100%` of buffers on `destroy()`
    - Mid-warmup `destroy()` leaks `0` GPU buffers
- **Off-GPU Strict Check (`01ddc71fc`):** `pnpm install --frozen-lockfile && TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 01ddc71fc in 23 s` (`0` cached: `19/19` repo checks `2.8 s`; `7/7` Turbo tasks — `@arcward/render` lint `1,230` / tsc / Node `321/321` `2,331/2,331`, `@arcward/web` lint `1,371` / tsc / `vite build` / Node `360/360` `2,195/2,195`).
- **Real Apple Metal 3 WebGPU Verification (`apple · metal-3`, `f16=true`, `sw=false`, `0` WebGPU validation errors):**
  - **Targeted Wave 4 Metal 3 browser suite (`25/25` files, `50/50` tests PASS in `2.62 s`):** all `25` converted scenery passes verified on hardware Metal 3 (`airglow-limb` `0.0164 ms`, `arch-earthshine` `0.0143 ms`, `galactic-band` `p50=0.2137 ms`, `gegenschein`, `lunar-moonbow` `0.0522 ms`, `sea-phosphor`, `anticrepuscular-rays` `0.0181 ms`, `green-flash` `0.0300 ms`, `nacreous-clouds` `0.0187 ms`, `noctilucent-clouds` `p50=0.0270 ms`, `summit-alpenglow` `0.040 ms`, `twilight-arch` `0.0300 ms`, `valley-mist` `0.4650 ms` full frame, `cloud-glory` `0.030 ms`, `halo-sundogs` `p50=0.0859 ms`, `parhelic-circle`, `sky-rainbow` `0.030 ms`, `sun-pillars` `0.0203 ms`, `upper-sprites`, `brash-ice` `p50=0.0270 ms`, `diamond-dust` `0.060 ms`, `glacier-calving` `p50=0.0270 ms`, `iceberg-drift` `p50=0.1029 ms`, `sea-smoke` `p50=0.0859 ms`, `volcanic-embers` `0.052 ms`).
  - **Full Uncached Metal 3 Strict Check:** `pnpm install --frozen-lockfile && TURBO_FORCE=true pnpm check --strict` recorded on final PR commit SHA.
