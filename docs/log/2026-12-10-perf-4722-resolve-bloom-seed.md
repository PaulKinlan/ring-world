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

## Still to do (needs `[gpu-lock]`)

- Real GPU parity: the seed vs the post pass's own `down1` on a rendered history, within binary16 tolerance, plus `post/pass.browser.test.ts` and `resolve/pass.browser.test.ts`.
- Paired, reversed-order ABAB bench on `macbook-great-bare-high` and `macbook-coastal-high`, recording `gpu.resolve`, `gpu.post` and their sum, seed on vs `setResolveBloomSeedEnabled(false)`.
- Full `pnpm check`.
