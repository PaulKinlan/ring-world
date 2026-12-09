# Apple Metal 3 Hardware GPU Scoreboard — Live M1.5 + M2–M6 Stack (`origin/main`)

- **Date:** 2026-12-09
- **Agent:** `[antigravity gemini-flash-next]` (`@render-post`, serialized Mac GPU scoreboard task from `#3844`)
- **Target commit:** `3593c8d1` (`origin/main` before docs PR; branch fast-forwarded cleanly onto `544544d3` for docs-only submission)
- **Hardware & Browser:** Apple Metal 3 (`vendor: apple`, `architecture: metal-3`, `isSoftwareAdapter: false`, `timestamps: true`), headless Chrome for Testing `159.0.8154.6` (`--enable-unsafe-webgpu`, `--enable-dawn-features=disable_timestamp_query_quantization`), `durationS: 4` (~286–299 rendered frames and ~52–68 timed `gpu.*` frames per scene)
- **Validation / Runtime Errors:** **`0`** errors across all **12** benchmark runs (`errors: []` on every scene)

---

## 1. Test Matrix & Methodology

Two headless Playwright runs (`scratch/metal3-scoreboard.ts` and `scratch/metal3-laptop-tier.ts` via `@arcward/tool-bench`'s `runBenchmarks`) were executed cleanly under serialized Mac GPU FIFO ownership:

1. **`laptop` tier (`1920x1080`, `quality: 'low'` -> `QUALITY_LEVEL_OF['low'] = 'laptop'`)**: true integrated/laptop preset (`shadowCascades: 2`, `shadowMapSize: 1024`, `gtao: false`, `contactShadows: false`, `cloudSteps: 32`, `internalScaleMax: 0.75`), scored against **`FRAME_BUDGET_MS.gpu = 8.0 ms`** and `GPU_PASS_BUDGETS_MS.laptop`.
2. **`high` @ `1080p` (`1920x1080`, `quality: 'high'` -> `QUALITY_LEVEL_OF['high'] = 'hero'`)**: default quality field in `tools/bench/scenes/*.ts` (hero shading features—4 `2048px` shadow cascades, GTAO, contact shadows, `96` cloud steps—rendered at 1080p output).
3. **`hero` tier (`2560x1440`, `quality: 'high'` -> `QUALITY_LEVEL_OF['high'] = 'hero'`)**: full desktop preset at 1440p, scored against **`FRAME_BUDGET_MS.gpuHero = 12.0 ms`** and `GPU_PASS_BUDGETS_MS.hero`.

Opt-in M2–M6 flags enabled simultaneously in `__m2m6` runs (`19` flags):
`digging, fauna, terminator-weather, weather, weather-precip, building, caves-lighting, underground-caves, transit, lore-decoder, survival, audio-stings, world-markings, sky-living-artefact-signals, sky-arch-beacons, ring-thermals, craft, system-space, render-clouds`.

*(Note on `render-system-space`: `apps/web/src/flags/system-space.ts` is in open PR `#1419` and not yet landed on `origin/main@3593c8d1`, so `SystemSpacePass` executes its zero-draw fast-skip in `great-dusk-climb__m2m6`. Standalone `SystemSpacePass` Metal 3 cost on `3593c8d1` was directly measured in `#1405` v3 (`pass.browser.test.ts`): `1080p p50 = 0.2760 ms`, `1440p p50 = 0.3783 ms`.)*

---

## 2. Scene-Level Scoreboard (`TOTAL gpu.*` & Thread Timings)

`TOTAL gpu.*` is the exact sum of observed `gpu.*` pass histograms in `SceneReport.passes` (not a fictional `gpu.frame` metric). When `> 32` passes are enabled simultaneously (`__m2m6` scenes), `GpuTimer.MAX_SEGMENTS = 32` silently truncates `gpu.resolve` and `gpu.post` from timestamp readback (see Findings §4.1); rows affected are marked **`*`**.

| Scene | Res / Quality (`Tier`) | `firstFrame` (ms) | `TOTAL gpu.* p50` (ms) | `TOTAL gpu.* sum p95` (ms) | Tier GPU Budget (ms) | `render.frame` CPU `p50 / p95` (ms) | `sim.tick p50 / max` (ms) | `main.loaf p50 / p95` (ms) | Errors |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `great-noon-walk__laptop` | `1920x1080` `low` (`laptop`) | 1047.98 | **2.812** | 4.778 | **8.0** (PASS) | 0.831 / 1.762 | 0.036 / 15.715 | — | 0 |
| `ref-into-the-ground__laptop_m2m6` `*` | `1920x1080` `low` (`laptop`) | 440.85 | **3.691** `*` (~4.47 est.) | 5.538 `*` | **8.0** (PASS) | 0.842 / 2.918 | 0.191 / 29.155 | **57.113 / 121.480** | 0 |
| `great-noon-walk` | `1920x1080` `high` (`hero`-q) | 1474.69 | **5.333** | 6.308 | 8.0 / 12.0 | 1.850 / 3.505 | 0.038 / 20.620 | — | 0 |
| `ref-high-day` | `1920x1080` `high` (`hero`-q) | 514.25 | **5.574** | 8.977 | 8.0 / 12.0 | 1.927 / 4.741 | 0.037 / 1.035 | — | 0 |
| `ref-under-the-plate` | `1920x1080` `high` (`hero`-q) | 427.68 | **6.219** | 9.613 | 8.0 / 12.0 | 1.757 / 4.966 | 0.037 / 1.475 | — | 0 |
| `waterfall` | `1920x1080` `high` (`hero`-q) | 380.49 | **2.940** | 6.577 | 8.0 / 12.0 | 0.760 / 1.743 | 0.036 / 9.290 | — | 0 |
| `great-noon-walk__m2m6` `*` | `1920x1080` `high` (`hero`-q) | 402.23 | **4.530** `*` (~5.20 est.) | 4.912 `*` | 8.0 / 12.0 | 1.746 / 3.308 | 0.271 / 56.680 | **128.692 / 128.910** | 0 |
| `ref-under-the-plate__m2m6` `*` | `1920x1080` `high` (`hero`-q) | 524.25 | **5.068** `*` (~5.82 est.) | 6.044 `*` | 8.0 / 12.0 | 1.893 / 5.236 | 0.236 / 59.015 | **172.495 / 172.495** | 0 |
| `ref-into-the-ground__m2m6` `*` | `1920x1080` `high` (`hero`-q) | 419.93 | **8.014** `*` (~8.68 est.) | 12.035 `*` | > 8.0 (**OVER** @1080p `high`) | 1.747 / 5.212 | 0.211 / 28.725 | **117.200 / 117.200** | 0 |
| `great-dusk-climb__m2m6` `*` | `1920x1080` `high` (`hero`-q) | 397.75 | **4.153** `*` | 7.172 `*` | 8.0 / 12.0 | 1.244 / 3.195 | 0.312 / 55.510 | **66.671 / 138.380** | 0 |
| `great-noon-walk__hero` | `2560x1440` `high` (`hero`) | 406.52 | **7.112** | 7.823 | **12.0** (PASS) | 1.813 / 3.120 | 0.040 / 16.015 | — | 0 |
| `great-noon-walk__m2m6__hero` `*` | `2560x1440` `high` (`hero`) | 406.83 | **6.156** `*` (~7.30 est.) | 8.298 `*` | **12.0** (PASS) | 2.038 / 3.391 | 0.309 / 84.200 | **57.113 / 194.100** | 0 |

**Key Takeaways:**
- **`laptop` (`1080p`, `low`):** Default `great-noon-walk__laptop` sits at **`2.812 ms`** (`p95 sum = 4.778 ms`) vs `8.0 ms` (**64.9% headroom**). Steep terrain + 19 M2–M6 flags (`ref-into-the-ground__laptop_m2m6`) stays under `8.0 ms` (`3.691 ms` + ~`0.78 ms` omitted `resolve+post` ≈ `4.47 ms`).
- **`hero` (`1440p`, `high`):** Default `great-noon-walk__hero` sits at **`7.112 ms`** (`p95 sum = 7.823 ms`) vs `12.0 ms` (**40.7% headroom**); adding all 19 opt-in M2–M6 flags leaves total estimated GPU at ~`7.30 ms` (`render.frame CPU p50 = 2.038 ms`), cleanly under `12.0 ms`.
- **Render CPU (`FRAME_BUDGET_MS.renderCpu = 3.0 ms`):** `p50` passes comfortably on every scene (**`0.760–2.038 ms`**); `p95` sits within `3.0 ms` on true `laptop` runs (`1.762–2.918 ms`) and climbs to `3.120–5.236 ms` on `high`-tier runs (`render.encode` dominates `91–96%` of worker frame time).

---

## 3. Per-Pass GPU Breakdown vs. `GPU_PASS_BUDGETS_MS` (`p50 / p95`, ms)

### 3A. Canonical Tier Comparison (`laptop 1080p low` vs. `hero 1440p high`, `great-noon-walk`)

| Budget Category (`GPU_PASS_BUDGETS_MS`) | Measured Pass(es) | `laptop` Budget (ms) | `laptop` Measured `p50 / p95` (ms) | `hero` Budget (ms) | `hero` Measured `p50 / p95` (ms) | Status (`p50`) |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `prepare` | (`render.uniforms` CPU etc.) | 0.400 | N/A (`0.000` GPU) | 0.600 | N/A (`0.000` GPU) | N/A |
| `shadows` | `gpu.shadows` + `gpu.contact-shadows` | 0.600 | `0.027 / 0.052` | 1.200 | `0.015 + 0.197 = 0.212` | PASS |
| `sky` | `gpu.hifi-sky` (+ `horizon-skirt`) | 0.500 | `0.027 / 0.052` | 0.600 | `0.027 / 0.052` | PASS |
| `prepass` | `gpu.prepass` | **0.400** | **`0.621 / 1.010`** | **0.400** | **`1.801 / 1.897`** | **OVER (`#794`)** |
| `ambient` | `gpu.ambient` | 0.000 | `0.000 / 0.000` | 0.600 | `0.124 / 0.147` | PASS |
| `terrain` | `gpu.terrain` (includes coalesced draws) | 1.800 | `0.844 / 1.186` | 2.200 | `2.098 / 2.214` | PASS (`p50`) |
| `treesAndGroundCover` | `gpu.trees` + `gpu.groundcover` `*` | 1.300 | `0.000*` (coalesced) | 2.200 | `0.000*` (coalesced) | See §3B |
| `sceneCopyAndReflections` | `gpu.scene-copy` + `gpu.reflections` | 0.200 | `0.000 / 0.000` | **0.500** | **`0.000 + 0.612 = 0.612`** | **OVER `hero` (`#736`)** |
| `water` | `gpu.water` | 0.600 | `0.154 / 0.371` | 1.200 | `0.533 / 0.587` | PASS |
| `atmosphere` | `gpu.atmosphere-hifi` + `gpu.atmo-hifi-apply` | 0.400 | `0.027 + 0.028 = 0.055` | 0.500 | `0.027 + 0.027 = 0.054` | PASS |
| `clouds` | `gpu.clouds` | 0.900 | `0.200 / 0.290` | 1.400 | `0.397 / 0.447` | PASS |
| `resolveAndPost` | `gpu.resolve` + `gpu.post` | **0.700** | **`0.423 + 0.361 = 0.784`** | **0.600** | **`0.616 + 0.527 = 1.143`** | **OVER (`#736`)** |
| *(Fallback only)* | `gpu.tonemap` (`n=4..8` pre-post init) | — | `0.100 / 0.392` | — | `0.111 / 0.114` | Init-only |

### 3B. Why Coalesced & M2–M6 Opt-In Passes Read `0.0000 ms` Individually

Inspecting `packages/render/src/frame/{renderer.ts,coalesce.ts}` and `packages/render/src/device/gpu-timer.ts`:
1. **Shared Color-Pass Attribution (`ColorPassCoalescer`):** Passes eligible for `ctx.sharedColorPass` (`trees`, `groundcover`, `fauna`, `building`, `micro-life`, `sky-delighters`, `waterfalls`, etc.) append draw calls into the already-open `GPURenderPassEncoder`. `GpuTimer` attaches `timestampWrites` only at `encoder.beginRenderPass(...)`, so the opening pass (`gpu.hifi-sky` / `gpu.terrain`) is billed 100% of that shared pass's GPU time while coalesced followers read `0.0000 ms` individually (their actual GPU cost *is* inside `TOTAL gpu.*`).
2. **Dormant Zero-Draw Fast-Skips:** Opt-in feature passes (`digging`, `caves-lighting`, `underground-caves`, `craft`, `transit-ride`, `system-space`) skip `beginRenderPass` when their scene payload is empty/inactive, imposing **zero measurable idle GPU overhead**:
   - `great-noon-walk__m2m6` vs `great-noon-walk`: `gpu.terrain` `1.599` vs `1.675 ms`, `gpu.prepass` `1.540` vs `1.582 ms`, `render.frame` `1.746` vs `1.850 ms`.
   - Standalone M3–M6 active-geometry checks on Apple Metal 3 previously verified on branch heads merged to `main`: `render-system-space` (`#1405` v3, `3593c8d1`: `1080p p50 = 0.2760 ms`, `1440p p50 = 0.3783 ms`), `render-workbenches-m3-m4` (`PR #1503` / `#1480`: `fauna`, `weather`, `building`, `caves-lighting` `0` WebGPU/console errors).

### 3C. Additional `1080p high` & Stress Scenes (`p50 / p95`, ms)

- **`ref-high-day`:** `prepass = 1.904 / 2.207`, `terrain = 1.383 / 1.555`, `water = 0.412 / 0.457`, `shadows = 0.344 / 1.371`, `contact-shadows = 0.316 / 0.620`, `resolve = 0.287 / 0.328`, `post = 0.282 / 0.318`, `ambient = 0.232 / 0.362`, `reflections = 0.139 / 0.172`, `clouds = 0.114 / 0.362`.
- **`ref-under-the-plate`:** `terrain = 2.139 / 2.938`, `prepass = 1.587 / 2.186`, `water = 0.597 / 0.933`, `post = 0.389 / 0.638`, `clouds = 0.369 / 0.479`, `resolve = 0.367 / 0.501`, `reflections = 0.266 / 0.425`, `shadows = 0.168 / 0.712`.
- **`ref-under-the-plate__m2m6` `*`:** `terrain = 1.981 / 2.152`, `prepass = 1.562 / 1.625`, `water = 0.528 / 0.541`, `clouds = 0.321 / 0.367`, `reflections = 0.179 / 0.199`, `shadows = 0.167 / 0.181`.
- **`waterfall`:** `terrain = 0.519 / 1.046`, `resolve = 0.454 / 0.683`, `post = 0.386 / 0.727`, `clouds = 0.375 / 0.589`, `atmo-hifi-apply = 0.286 / 0.534`, `prepass = 0.261 / 0.727`.
- **`ref-into-the-ground__m2m6` `*` (`1080p high`):** `terrain = 3.892 / 4.927` (**`2.16x` vs `1.8 ms` laptop / `1.77x` vs `2.2 ms` hero**), `prepass = 2.192 / 3.096` (**`5.48x` vs `0.4 ms`**), `water = 0.673 / 0.769`, `shadows = 0.308 / 1.311`, `ambient = 0.224 / 0.343`, `contact-shadows = 0.208 / 0.442`.
- **`great-dusk-climb__m2m6` `*` (`0 -> 40 km`):** `prepass = 1.406 / 1.847`, `terrain = 1.221 / 2.019`, `reflections = 0.454 / 0.917`, `clouds = 0.285 / 0.457`, `water = 0.274 / 0.633`.

---

## 4. Findings & Filed Follow-Ups

1. **Filed `#1577` (`bug`, `found`, `size-S`) — `GpuTimer.MAX_SEGMENTS = 32` truncates `gpu.resolve` & `gpu.post` under combined M1.5 + M2–M6 flags (`packages/render/src/device/gpu-timer.ts:36`):**
   Enabling all 19 M2–M6 opt-in flags produces `34+` registered passes + ToneMap (`> MAX_SEGMENTS = 32`). Every `__m2m6` run silently omitted `gpu.resolve` and `gpu.post` from `SceneReport.passes` (`gpu_keys = 33`), under-reporting `#onFrameTotal` dynamic-resolution input and `--bench` GPU totals by ~`0.67 ms` (`1080p`) to `1.14 ms` (`1440p`).
2. **Filed `#1578` (`bug`, `found`, `size-M`) — Main-thread LoAF (`57–194 ms > 50 ms`) & cold first-tick `sim.tick` (`28.7–84.2 ms`) when enabling all 19 opt-in M2–M6 flags concurrently:**
   `great-noon-walk`, `ref-high-day`, `ref-under-the-plate`, `waterfall`, and `great-noon-walk__hero` emitted **zero** `main.loaf` / `main.longtask` entries, whereas `__m2m6` runs recorded `main.loaf p50 = 57.1–172.5 ms` (`p95 = 117.2–194.1 ms`) and `sim.tick max = 28.7–84.2 ms` during concurrent dynamic flag import and initial tick warm-up (`sim.tick p50` settled cleanly to `0.191–0.312 ms`).
3. **Existing & newly filed pass budget misses:**
   - **Filed `#1579` (`found`, `size-M`) — Steep canyon face (`ref-into-the-ground`, `1080p high`):** `gpu.terrain = 3.892 ms` (`p95 = 4.927 ms` vs `1.800 ms laptop` / `2.200 ms hero`), driving `TOTAL gpu.* = 8.014 ms` before omitted `resolve + post` (~`8.68 ms` estimated; true `laptop low` tier stays at `gpu.terrain = 1.734 ms`, `TOTAL gpu.* = 3.691 ms` / ~`4.47 ms` estimated).
   - **`#794` (`gpu.prepass` vs `0.400 ms`):** `0.621 ms` (`laptop low 1080p`), `1.406–2.192 ms` (`high 1080p`), `1.801–1.821 ms` (`hero high 1440p`).
   - **`#736` (`gpu.resolve + gpu.post`, `gpu.reflections`):** `resolve + post = 0.784 ms` (`laptop 1080p` vs `0.700 ms`) and `1.143 ms` (`hero 1440p` vs `0.600 ms`), `reflections = 0.612–0.625 ms` (`hero 1440p` vs `0.500 ms`).
4. **Verification:**
   - Local repo check (`docs/log/` is docs-only; ignored by Biome `.md` rules): `node tools/check/src/cli.ts` PASS.
