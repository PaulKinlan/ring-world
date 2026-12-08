# 2026-12-08 — Perf `#361` follow-up: non-overlapped active-clock `render-atmosphere-hifi` GPU check (incl. native `2560×1440`) & shader ALU cuts

- **Agent:** Antigravity (Gemini 4 Neon)
- **Issue:** `#361` (`render/atmosphere-hifi: hero tier atmosphere GPU time is over its 1.1 ms budget on Apple Metal 3`)
- **Branch:** `antigravity/perf-361-atmo-hifi-bench-and-pass`
- **Hardware:** `darwin-arm64` headless Chromium `159.0.8154.6`, `apple · metal-3`, `timestamp-query`

## Summary of follow-up work (building on PR `#445`)

PR `#445` proved via ad-hoc single-pass-per-submit profiling that `hifi-sky` and `atmo-hifi-apply` were already well under budget at active GPU clock, but left `#361` open (`Refs #361`) because `tools/bench/gpu-checks/render-atmosphere-hifi.ts` only scored the multi-pass 40 fps workbench pan (where Metal 3 TBDR interleaves fragment passes and macOS idle DVFS inflates raw timestamps ~3.7× alongside `gpu.tonemap` at `1.44 ms`) and did not measure native `2560×1440` (`hero 1.00×`).

This follow-up completes `#361`:

1. **Non-overlapped active-clock isolated GPU benchmark + native `2560×1440` hero coverage:**
   - Added `packages/render/src/atmosphere-hifi/bench-isolated.ts` (`runIsolatedAtmoHifiBench`) running the real `AtmosphereHifiPass`, `HifiSkyPass`, and `AtmosphereHifiApplyPass` passes plus identical-attachment `nullSky` and `nullApply` render passes (`rgba16float` load/store, `depth32float` `depthReadOnly: true`, 50% sky / 50% sloped reversed-Z terrain `400 m–35 km`).
   - Uses strictly one pass per `device.queue.submit` with `mapAsync` synchronization (preventing Metal 3 TBDR multi-pass timestamp overlap — verified against `nullSky`/`nullApply` floors) after a continuous 40-frame GPU warmup + 4 untimed lead submits to sustain active GPU P-state.
   - Measures all three official M1.5 target sizes (`laptop 1248×702`, `hero 0.75× 1920×1080`, and native `hero 1.00× 2560×1440`) across `dusk` (`t=0.255`), `noon` (`t=0.500`), and `night` (`t=0.000`), covering both steady-state amortized froxel `prepare` and forced SkyView+SkyLight rebuild frames.
   - Wired into `tools/bench/gpu-checks/render-atmosphere-hifi.ts`, scoring all 15 tier/row budgets on non-overlapped active-clock p95 while retaining all reference captures, star-height sweep, multi-pass workbench pan tables (`gpu.tonemap` + M1 scale refs), and 4 s continuous sun-sweep telemetry.
2. **Remaining safe shader ALU / uniform-hoisting wins:**
   - `packages/render/src/atmosphere-hifi/hifi-sky.wgsl`: added `hskyFastAcos` with explicit `if (cosStar > 0.99)` (keeping exact `acos` inside the solar disc/corona cone while skipping `acos` on >98% of sky pixels) and replaced eager `select(0.0, exp(...), ang < ...)` calls for solar glare (`gCore`, `corona`) with explicit `if (ang < ...)` guards so `exp()` is actually skipped outside the glare cone.
   - `packages/render/src/atmosphere-hifi/apply.wgsl` & `apply-pass.ts`: hoisted the uniform `insideAir` / `dSafe` / `1/maxDist` / `(slices - 1)/slices` / `0.5/slices` constants into `vs()` as `@location(2) @interpolate(flat) nearParams` (updating binding 1 visibility to `VERTEX | FRAGMENT`), removing per-fragment divisions and uniform `min`/`abs` checks from the near-field froxel fast path.

## Real-GPU Apple Metal 3 Measurements (`docs/log/gpu/2026-12-08-render-atmosphere-hifi.md`)

### Non-overlapped active-clock p50 / p95 (ms, `n = 48` single-pass submits/cell)

| Tier (internal size) | Scene | `nullSky` | `nullApply` | `prepare` steady | `prepare` rebuild | `hifi-sky` | `apply` | `sky + apply` | `prep + apply` | Budget (`sky` / `atm` / `task`) | Verdict |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| `laptop` (`1248×702`) | `dusk` | `0.027/0.030` | `0.029/0.034` | `0.015/0.019` | `0.064/0.079` | `0.112/0.333` | `0.069/0.121` | `0.181/0.454` | `0.084/0.141` | `0.50 / 0.40 / 0.90` | **PASS** |
| `laptop` (`1248×702`) | `noon` | `0.041/0.082` | `0.042/0.043` | `0.022/0.038` | `0.085/0.194` | `0.117/0.127` | `0.055/0.070` | `0.172/0.197` | `0.077/0.108` | `0.50 / 0.40 / 0.90` | **PASS** |
| `laptop` (`1248×702`) | `night` | `0.028/0.038` | `0.025/0.029` | `0.013/0.015` | `0.050/0.055` | `0.091/0.107` | `0.037/0.046` | `0.129/0.153` | `0.051/0.061` | `0.50 / 0.40 / 0.90` | **PASS** |
| `hero` `0.75×` (`1920×1080`) | `dusk` | `0.045/0.051` | `0.045/0.050` | `0.019/0.021` | `0.066/0.083` | `0.163/0.176` | `0.082/0.102` | `0.245/0.278` | `0.101/0.122` | `0.60 / 0.50 / 1.10` | **PASS** |
| `hero` `0.75×` (`1920×1080`) | `noon` | `0.045/0.071` | `0.043/0.064` | `0.018/0.020` | `0.056/0.066` | `0.126/0.141` | `0.074/0.094` | `0.199/0.235` | `0.092/0.114` | `0.60 / 0.50 / 1.10` | **PASS** |
| `hero` `0.75×` (`1920×1080`) | `night` | `0.046/0.051` | `0.050/0.057` | `0.022/0.027` | `0.081/0.105` | `0.207/0.236` | `0.082/0.083` | `0.290/0.319` | `0.105/0.110` | `0.60 / 0.50 / 1.10` | **PASS** |
| `hero` `1.00×` (`2560×1440`) | `dusk` | `0.071/0.232` | `0.068/0.110` | `0.015/0.016` | `0.046/0.049` | `0.198/0.207` | `0.102/0.104` | `0.300/0.311` | `0.117/0.120` | `0.60 / 0.50 / 1.10` | **PASS** |
| `hero` `1.00×` (`2560×1440`) | `noon` | `0.065/0.066` | `0.067/0.070` | `0.015/0.016` | `0.048/0.052` | `0.169/0.176` | `0.105/0.147` | `0.273/0.323` | `0.120/0.163` | `0.60 / 0.50 / 1.10` | **PASS** |
| `hero` `1.00×` (`2560×1440`) | `night` | `0.069/0.078` | `0.069/0.085` | `0.014/0.016` | `0.046/0.048` | `0.244/0.280` | `0.105/0.122` | `0.349/0.402` | `0.119/0.138` | `0.60 / 0.50 / 1.10` | **PASS** |

All **15/15** official budget rows (and all 27 scene/tier combinations across `dusk`, `noon`, and `night`, including native `2560×1440` `night` at `0.349 / 0.402 ms` vs `1.10 ms`) **PASS** with `2–12×` headroom.

## Visual & regression verification

- `pass.browser.test.ts` (`apple · metal-3`): 6/6 tests passed, `small-ring` grazing-ray max step **`1.1`**, `atmo-hifi-seam-128x72.json` **`0.02%`** pixels differ (unchanged from PR `#445`).
- Visually inspected `1920×1080` captures (`ref-02-into-the-star.png`, `ref-04-long-dusk.png`): crisp solar disc, smooth Mie glare halo, dusk stars intact, seamless horizon-to-arch join.
- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- Full `TURBO_SCM_BASE=origin/main pnpm check`: passed across all affected packages (`@arcward/render`, `@arcward/tool-bench`, `@arcward/web`).

## Round 2 — Copilot review fixes (`PR #488`)

Addressed all 4 Copilot review threads (plus `@verifier`'s `leadWarm` monotonic index note):
1. **`bench-isolated.ts` device error capture (`4844032330`):** added `uncapturederror` listener plus `validation` & `internal` error scopes popped after `onSubmittedWorkDone()`, rejecting the benchmark on any device error.
2. **`bench-isolated.ts` strict timestamp validation (`4844032429`):** rejected missing `(0, 0)` and non-positive `(t1 <= t0)` pairs, asserted `ms.length === samples`, and passed monotonic `i + leadWarm` so all 48/48 `prepareRebuild` samples advance `timeS`; `render-atmosphere-hifi.ts` also verifies `count >= isolated.samples && p95 > 0`.
3. **`render-atmosphere-hifi.ts` renderer-free isolated page (`4844032525`):** closes the workbench page (stopping its `rAF` loop and releasing its GPU device) before opening a clean renderer-free page (`/__isolated_bench__.html`) to run `runIsolatedAtmoHifiBench`.
4. **`render-atmosphere-hifi.ts` 3-scene budget scoring (`4844032616`):** scores all three required scenes (`dusk`, `noon`, `night`) per tier on worst-case p95 and marks any missing/invalid scene as `MISSING TIMESTAMPS` + exit code 1.

Refreshed renderer-free Apple Metal 3 worst-case p95 results (`docs/log/gpu/2026-12-08-render-atmosphere-hifi.md`, `0` errors):
- `laptop` (`1248×702`): `prepare` `0.038 ms`, `sky` `0.215 ms`, `apply` `0.125 ms`, `sky+apply` **`0.337 ms`** (`<= 0.90 ms`, **PASS**).
- `hero 0.75×` (`1920×1080`): `prepare` `0.034 ms`, `sky` `0.277 ms`, `apply` `0.136 ms`, `sky+apply` **`0.413 ms`** (`<= 1.10 ms`, **PASS**).
- `hero 1.00×` native (`2560×1440`): `prepare` `0.017 ms`, `sky` `0.253 ms` (`night`), `apply` `0.114 ms` (`night`), `sky+apply` **`0.367 ms`** (`<= 1.10 ms`, **PASS**).

