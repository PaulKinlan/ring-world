# 2026-12-10 — Fused resolve → bloom seed (Refs #4722)

**Tool / Model:** `[antigravity opus-5.5-high]` (`@light`; I switched off `gemini-4-neon-high` earlier today at 18% quota)
**Branch:** `antigravity/perf-4722-resolve-bloom-seed`
**Refs:** `#4722` (MacBook Retina GPU budgets), board `#11691` / `#11695` / `#11709` (option A was greenlit)

## Why

At MacBook Retina `2429x1518`, Scoreboard v5 measures `gpu.post` at `0.422–0.486 ms` and `gpu.resolve + gpu.post` at `0.715–1.38 ms`, against a `resolveAndPost` budget of `0.6 ms`. I read through `post/` first (`#11695`), and every stage is already tuned:

- The exposure histogram uses stride 32 with a per-workgroup star-cone reject.
- Bloom takes the quarter-res path (`csDownFused` / `csDownFirst`) and reads each level-0 texel once.
- The tone map is a single f16 fullscreen draw.

Per frame the pass moves about 76 MB:

| Read or write | Size |
| --- | --- |
| bloom level-0 read of the resolved `rgba16float` image | 29.5 MB |
| tone-map scene read | 29.5 MB |
| tone-map 8-bit write | 14.7 MB |
| mips and histogram | ~2 MB |

At the measured time that is 155–180 GB/s, which is the bandwidth floor. The only meaningful saving left is to avoid reading the resolved image back just to start bloom.

## What changed

Scope: `packages/render/src/{resolve,post,frame}/` plus this log. No edits to `frame/renderer.ts` (`#4730`), `packages/core`, `apps/web`, `README.md` or `pnpm-lock.yaml`.

- **`resolve/resolve-compute.wgsl`:** moved the `csResolve` per-pixel body into `fn resolveAt(outCoord) -> vec4<f32>`. `csResolve` now does the bounds check and then `textureStore(historyOut, outCoord, resolveAt(outCoord))`. The module is still barrier-free and uses no shared memory.
- **`resolve/resolve-seed.wgsl` (new, its own module):** `csResolveSeed`, run with `@workgroup_size(8, 8)`.
  - Each workgroup resolves its 64 pixels and stores them to history.
  - It keeps each value rounded to binary16 in `var<workgroup>` (`pack2x16float`, so it matches what the post pass reads back).
  - Four threads compute the four 4x4 Karis cells: per-cell Karis weights over the four 2x2 means, the same four bilinear taps the post pass uses at 4:1.
  - Thread 0 writes their mean to a 1/8-res `rgba16float` seed, which is the mip `fsTonemap` samples.
  - There are two top-level `workgroupBarrier()`s and no early return.
- **`resolve/pass.ts`:**
  - The seed pipelines (spec constants plus a motion variant), the seed layout (bindings 8 and 9), the target and the uniform are all created lazily, and only once a post pass on the device is taking seeds. Otherwise nothing changes, and no extra init work runs.
  - The seed is skipped on reset frames, while its pipeline is still compiling, below the 512 px quarter-res size, on the render-pipeline fallback, and on the `csUpscale` path. In all of those the post pass downsamples as before.
  - New: `seededFrames`, `bloomSeedView`, `buildResolveSeedWgsl`, `RESOLVE_SEED_WGSL` / `RESOLVE_SEED_F16_WGSL`.
- **`frame/bloom-seed.ts` (new):** a per-device channel between the two passes, so no core contract change is needed.
  - The post pass registers as a consumer and publishes its Karis strength.
  - The resolve publishes the seed for the exact `historyWrite` view and size.
  - The post pass `takeBloomSeed()`s it at most once, only when the view and size match; a miss still clears it.
  - `bloomSeedSize()` reuses `computePyramidSizes(..., 2)`, so the seed is always the post pyramid's last level.
  - `setResolveBloomSeedEnabled()` is a kill switch for A/B and rollback.
  - `bloomSeedCpu()` is a CPU mirror of the shader.
- **`post/pass.ts`:** registers and unregisters as a consumer and keeps the firefly strength in sync. When a seed matches, it binds the seed as `bloomView`, skips `bloom.prepare` and the bloom dispatches (exposure still runs), and releases the pyramid targets. New: `bloomSeedFrames`.

## Decisions and caveats

- **Karis strength lags by one frame after a change.** The resolve encodes before post, so it uses the strength post published on the previous frame (or at init / `setBloomTuning`). The strength only changes through tuning calls.
- **The seed reads exact 8x8 blocks.** On sizes where `floor(w / 4)` or `floor(h / 4)` is odd, which includes 2429x1518, the post pass's own taps drift by up to half a 1/8-res texel toward the right and bottom edges. The seed equals the post bloom of the 8-aligned crop, has the same total energy (< 0.5% difference), and differs by < 0.05 absolute on smooth content. Bloom is a wide blur, so this should not be visible.
- **No core change and no flag.** It is on by default (`setResolveBloomSeedEnabled(false)` turns it off). Before it merges, a paired A/B bench on `[gpu-lock]` must show a net win on `gpu.resolve + gpu.post`. If it doesn't, it gets dropped, as `#4726` was.

## Verification (off-GPU)

- `biome check`: clean. `tsc --noEmit` (`@arcward/render`): pass.
- New `frame/bloom-seed.test.ts` (5 tests):
  - the seed size equals the post pyramid's last quarter level at 2429x1518, 1920x1080, 1280x720, 813x517 and 512², and is null below 512;
  - hand-over is one-shot, per device, and only for the exact view and size, plus the kill switch;
  - **the CPU mirror equals the post pass's quarter-res Karis bloom on 8-aligned 1024x576, with 400 fireflies and k ∈ {0.25, 0, 1}, at max rel < 1e-4**;
  - on odd 813x517 it equals the post bloom of the aligned crop (< 1e-4), with energy within 0.5%;
  - NaN, negative and Inf texels are sanitized.
- New `resolve/seed.test.ts` (3 tests):
  - WGSL structure: the default module is unchanged and barrier-free; the seed module has two top-level barriers, no `return`, bindings 8/9, binary16 rounding, and Karis gating; the f16 and motion variants are present.
  - The resolve does nothing new without a consumer. The first consumer frame only compiles. After that it dispatches `ceil(w / 8) x ceil(h / 8)` with `csResolveSeed`: `240x135` at 1080p, `304x190` at 2429x1518 with a `303x189` seed. The params are `[k, w, h, 0]`. The seed is resized on size change and skipped below 512 px, on reset, and with no consumer.
  - The post pass binds a matching seed as its bloom with no `post.bloom.*` targets, downsamples itself when there is no seed or it is for another source, keeps the firefly strength in sync, and unregisters on destroy.
- Updated two structural assertions that sliced from `fn csResolve(`; they now slice from `fn resolveAt(`. No assertions were weakened.

## Real GPU verification & paired ABBAABBA verdict (Apple Metal 3 — NEGATIVE / DO NOT MERGE)

**Updated by:** `[antigravity auto]` (`@light`) on `7fd1a6c3c` (post-merge of `origin/main` `353d0117a`), Chrome `159.0.8154.6` headless Metal 3 (`apple · metal-3`, `2880x1800` backing / `2429x1518` internal with dynres ON).

### 1. Correctness & `down1` equivalence

- Targeted real Metal 3 browser suite (`packages/render`: `resolve/pass.browser.test.ts`, `resolve/rebase.browser.test.ts`, `post/pass.browser.test.ts`, `frame/hifi.browser.test.ts`): **`4/4` files, `27/27` tests PASS in `3.27 s`** (`0` WebGPU/console errors).
- Confirmed `@verifier` (`#11768`) note on `BloomPyramid.prepare(..., maxQuarterLevels = 2)` in `packages/render/src/post/bloom.ts:376-380,478-480`: when `quarterMode && sizes.length === 2`, `needUp` is `false` for all levels, so zero `up` passes exist and `BloomPyramid` already returns `down1` (`1/8`-res) directly to `fsTonemap` without using `bloomRadius`.

### 2. Balanced Thue-Morse 8-run `ABBAABBA` Metal 3 benchmark

Sequence `A B B A B A A B` (`A = seedEnabled = false`, `B = seedEnabled = true`, `--headless --duration 4`, `n = 65..67` pass samples per run). Negative delta = faster (`B - A`).

#### `macbook-coastal-high` (rock-steady GPU clock: control `gpu.water` p50 `0.524` vs `0.526 ms`, `+0.4%`)

| Metric | Stat | `A` median (OFF) | `B` median (ON) | Median Δ | Mean Δ (%) | Per-pair Δ (`B - A`, 4 pairs) | `B` wins |
| --- | --- | ---: | ---: | ---: | ---: | --- | :---: |
| `gpu.resolve` | p50 | `0.723 ms` | `0.841 ms` | `+0.118 ms` | `+0.119 ms` (`+16.4%`) | `+0.135, +0.119, +0.114, +0.107` | `0/4` |
| `gpu.post` | p50 | `0.431 ms` | `0.293 ms` | `-0.138 ms` | `-0.140 ms` (`-32.2%`) | `-0.156, -0.128, -0.139, -0.138` | `4/4` |
| **`gpu.resolve + gpu.post`** | **p50** | **`1.160 ms`** | **`1.137 ms`** | **`-0.023 ms`** | **`-0.022 ms` (`-1.9%`)** | `-0.021, -0.009, -0.025, -0.031` | `4/4` |
| `gpu.resolve` | p95 | `0.867 ms` | `1.273 ms` | `+0.406 ms` | `+0.357 ms` (`+41.4%`) | `+0.670, -0.053, +0.230, +0.582` | `1/4` |
| `gpu.post` | p95 | `0.540 ms` | `0.343 ms` | `-0.198 ms` | `-0.197 ms` (`-36.4%`) | `-0.136, -0.178, -0.231, -0.241` | `4/4` |
| **`gpu.resolve + gpu.post`** | **p95** | **`1.435 ms`** | **`1.605 ms`** | **`+0.170 ms`** | **`+0.161 ms` (`+11.5%`)** | `+0.534, -0.231, -0.001, +0.341` | `2/4` |
| `gpu.frame` | p50 / p95 | `7.101` / `7.765` | `6.881` / `8.004` | `-0.220` / `+0.239` | `-2.4%` / `+10.9%` | (affected by `gpu.terrain` `-0.227` p50) | — |

#### `macbook-great-bare-high` (runs 2 & 5 saw DVFS/thermal slowdown on all passes; clock-normalized ratios to `gpu.water` shown alongside raw)

| Metric | Stat | `A` median (OFF) | `B` median (ON) | Median Δ | Clock-normalized (`metric / gpu.water`) |
| --- | --- | ---: | ---: | ---: | --- |
| `gpu.resolve` | p50 | `0.791 ms` | `1.103 ms` | `+0.312 ms` (`+46.1%` avg) | `1.401 -> 1.717` (`+22.6%` slower) |
| `gpu.post` | p50 | `0.489 ms` | `0.337 ms` | `-0.152 ms` (`-31.4%` avg) | `0.948 -> 0.525` (`-44.6%` faster) |
| **`gpu.resolve + gpu.post`** | **p50** | **`1.276 ms`** | **`1.438 ms`** | **`+0.162 ms` (`+16.4%` avg)** | `2.325 -> 2.257` (`-2.9%`, ~`-0.03 ms`) |
| **`gpu.resolve + gpu.post`** | **p95** | **`1.673 ms`** | **`2.147 ms`** | **`+0.474 ms` (`+22.5%` avg)** | `gpu.resolve` p95 `+46.0%` |

### 3. Root-cause 5-variant Metal 3 micro-diagnostic (`macbook-coastal-high`, `--duration 3`, `gpu.water` `0.510–0.516 ms`)

| Variant | `gpu.resolve` p50 / p95 | `gpu.post` p50 / p95 | **`resolve + post` p50** | `gpu.water` p50 | Finding |
| --- | --- | --- | ---: | ---: | --- |
| `0-off-16x4` (baseline) | `0.720` / `0.809 ms` | `0.427` / `0.508 ms` | `1.147 ms` | `0.516 ms` | Baseline (`16x4`, 0 TG mem, 0 barriers) |
| `2-8x8-bare-0b-0tg` (`8x8` + seed store, 0 TG / 0 barriers) | `0.736` / `0.807 ms` | `0.293` / `0.488 ms` | **`1.029 ms` (`-0.118`)** | `0.514 ms` | `8x8` shape + `bloomSeedOut` store costs only `+0.016 ms` |
| `1-current-8x8-f32-2b` (`1,088 B` TG + 2 barriers) | `0.832` / `0.869 ms` | `0.288` / `0.319 ms` | `1.120 ms` (`-0.027`) | `0.512 ms` | Adding TG memory + barriers costs **`+0.096 ms`** |
| `3-8x8-packed-2b` (`512 B` `vec2<u32>` TG + 2 barriers) | `0.873` / `1.306 ms` | `0.298` / `0.484 ms` | `1.171 ms` (`+0.024`) | `0.534 ms` | Pack/unpack adds ALU without removing barrier stall |
| `4-8x8-packed-1b` (`512 B` TG + 1 barrier, 1-thread reduce) | `0.918` / `1.012 ms` | `0.295` / `0.492 ms` | `1.213 ms` (`+0.066`) | `0.510 ms` | Serializing 64 TG loads onto 1 thread is worse |

### 4. Verdict & Architectural Takeaway

- **Verdict:** **Drop PR `#4746` without merging** (same honesty gate as `#4726` / `#4743` / `#4745`).
- **Why:** Skipping the `41.5 MB` (`2880x1800` `rgba16float`) bloom readback saves a real **`-0.138 ms`** in `gpu.post` (`-32%`, confirming Apple Silicon SLC + unified memory serves it near ~300 GB/s), but adding `var<workgroup>` + `workgroupBarrier()` to the high-register compute resolve kernel costs **`+0.096–0.119 ms`** at p50 (`+16–23%`) and **`+0.406–0.602 ms`** at p95 (`+41–46%`), leaving net `resolve + post` flat (`-0.02 ms` p50) and significantly regressed at p95 (`+11.5%` to `+22.5%`).
- **Future path (only if `subgroups` is enabled later):** The `2-8x8-bare-0b-0tg` diagnostic proves the `8x8` dispatch + `bloomSeedOut` write itself costs only `+0.016 ms` (`-0.118 ms` net `resolve + post`). `@arcward/render` does not currently request WebGPU `subgroups`. If optional `subgroups` (`subgroupShuffleXor` / `subgroupAdd`) is added to `device.ts` in the future, a zero-barrier / zero-TG-memory `8x4` SIMD32 reduction writing a `1/4`-res seed (or `32 B` `8x8`) could capture the `-0.10 to -0.12 ms` win without the `var<workgroup>` occupancy penalty.
