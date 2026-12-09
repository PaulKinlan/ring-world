# 2026-12-09: `PostPass` and `ResolvePass` on Apple Metal 3: audit, no code change

**Tool / model:** `[antigravity opus-5.5-high]` (`render-sky`; started on `gemini-flash-next`, switched when its quota ran low)
**Branch:** `antigravity/perf-render-post-resolve-metal3`
**Assignment:** coordinator `#4945`. Benchmark the bloom, tone map and temporal resolve passes at `1080p` and `1440p` on real Apple Metal 3, and optimise the WGSL where that gives a genuine gain with parity.

**Result:** I changed no code. Both passes already run close to the memory bandwidth they need, and every parity-safe change I measured landed within noise. This log records the numbers, the method, and two measurement traps, so the next person can skip the dead ends.

## Setup

- Apple Metal 3 Mac (other agents on this machine report an M4 Pro, whose peak memory bandwidth is `273 GB/s`), Chromium `--headless` (`probe-post-resolve.mts`, `diag-post-resolve.mts` and `ablate-resolve.mts`; the scripts are in the session scratch folder, not the repo).
- Scene: the full HiFi pipeline (`prepass`, `DiggingPass` with 64 carved chunks, `SkyPass`, `scene-copy`, `ResolvePass` with TAA, `PostPass`). `quality: 'high'`, so the internal resolution is `1.0x` at both sizes. `0` WebGPU errors in every run.

## Baseline (`gpu.<pass>` histograms, p50/p95 ms, `n = 12` timed frames)

| Size | `resolve` (TAA) | `resolve` (`taa: false`) | `post` (auto-exposure + bloom + tone map) | `post` without bloom |
| --- | --- | --- | --- | --- |
| `1920x1080` | `0.374 / 0.700` | `0.181 / 0.246` | `0.244 / 0.568` | `0.144 / 0.242` |
| `2560x1440` | `0.642 / 0.976` | `0.339 / 0.663` | `0.432 / 0.598` | `0.249 / 0.353` |

At `1440p` with `scale = 0.75` (internal `1920x1080`) the resolve costs `0.595 ms`. With no motion target, where every pixel reprojects from depth, it costs `0.579 ms`, `0.08 ms` less than with motion vectors. That is about what reading the extra `rg16float` texture costs.

## Why there is little room

These are rough traffic figures for `2560x1440` (`3.69 M` pixels), assuming each texel crosses the bus once:

- `csResolve` reads scene colour (`8 B`), depth (`4 B`), motion (`4 B`) and history (`8 B`), and writes history (`8 B`): about `118 MB` per frame. At `0.64 ms` that is `~184 GB/s`, about two-thirds of the M4 Pro's `273 GB/s` peak. The `taa: false` upscale is nearly a pure copy (`~59 MB` in `0.339 ms`, `~174 GB/s`). So TAA costs only `~0.3 ms` more than copying the image.
- `PostPass` reads the resolved image twice (the bloom's level-0 downsample, then the tone map) and writes the swapchain: about `74 MB` in `0.43 ms`, `~170 GB/s`. The exposure histogram samples only 1 pixel in `32 x 32` at this size, so its cost is negligible. In production the bloom gate dispatch does not run: `Renderer` sets `ctx.artDials`, so `gateFrameUniforms` is `null`.

To make either pass much faster you would have to move fewer bytes: smaller target formats, or storage that the GPU can compress losslessly. Both mean changing `RENDER_TARGETS` in `packages/core` or how the passes share targets, which is outside this task.

## Bit-exact ablation of `csResolve` (paired, inside one frame, on the real targets)

Method: a probe pass at order `799` reuses that frame's real `sceneColor`, `depth`, `motion` and `history` views. Each frame it runs 4 reps of every variant, each in its own compute pass with its own timestamps, all writing to the same scratch texture so that write-after-write hazards serialise them. The order rotates and mirrors per rep and per frame, and an untimed warm-up dispatch runs first. 12 frames give `n = 48` samples per variant. I compared each variant's output with the base output bit for bit, after checking the base output is not empty (`14,745,600` non-zero halves at `1440p`).

| Variant | `1080p` moving | `1440p` moving | `1440p` still | bitDiffs |
| --- | --- | --- | --- | --- |
| V0 base (`8x4` workgroups) | `0.2979 ms` | `0.5353 ms` | `0.4731 ms` | – |
| V1 load all 5 motion texels next to the depth taps (removes one dependent fetch) | `-1.7%` | `-1.2%` | `-0.4%` | `0` |
| V2 `8x8` workgroups | `-2.7%` | `-2.8%` | `-0.3%` | `0` |
| V3 `16x8` workgroups | `-1.4%` | `-3.1%` | `+1.2%` | `0` |

The p10 values agree within `1.3%` for every variant. I am not shipping any of them: a `~0.015 ms` median change that p10 does not support is not a real gain.

## Two measurement traps

1. **Position bias in in-frame ablations.** My first run of the harness above had no warm-up dispatch, and V0 always took the first slot of the frame. That pass's begin timestamp includes waiting for the previous render passes, so V0 looked `10-27%` slower than the rest. That gap was entirely the harness. Add an untimed warm-up pass and rotate the first slot across frames.
2. **`gpu.post` overcounts when auto-exposure is off.** With `autoExposure: false`, `gpu.post` reads `1.6 ms` at `1440p` instead of `0.25 ms`. Wall-clock time for `frame()` plus `onSubmittedWorkDone()` is `2.10 ms` with auto-exposure off and `2.20 ms` with it on (`n = 32` each), so that time is not real. My best explanation: the tone map's vertex stage reads only `exposureState`, and when no reduce dispatch writes that buffer in the frame, the vertex stage can start early on a tile-based GPU. The begin-of-pass timestamp then lands inside earlier passes, and the reading (`~1.6 ms`) roughly equals digging + resolve + tone map. I found no code outside `packages/render/src/post/` that turns auto-exposure off, so production should not hit this. Workbench and test numbers taken with manual exposure are misleading, though, and so is any per-frame GPU sum fed to dynamic resolution in that mode.

## Checks

No code changed, so the only checks are `node tools/check/src/cli.ts` and the Markdown in this log.
