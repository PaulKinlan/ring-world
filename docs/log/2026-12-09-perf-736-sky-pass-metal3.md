# 2026-12-09: `SkyPass` on Apple Metal 3, audit and WGSL optimization (`#4929`, `Refs #736`)

- **Tool / model:** Antigravity, `render-trees` worker. Started on `gemini-flash-next`, switched to `opus-5.5-high` when flash quota fell to 19%, then switched by coordinator to `hydrogen-l-tf-high` during final verification.
- **Branch:** `antigravity/perf-736-sky-pass-metal3`, branched from `origin/main@e71f29e9`.
- **Files changed:** `packages/render/src/sky/sky.wgsl`, `packages/render/src/sky/guards.test.ts`, and this log. I did not edit `sky/pass.browser.test.ts`, `packages/render/src/index.ts`, `packages/core`, workflows or the lockfile.

## Summary

The default-on bare-`/` `SkyPass` costs `0.100–0.129 ms` at 2560x1440 and `0.058–0.075 ms` at 1920x1080 on an Apple M4 Pro (Metal 3). Those figures are per draw, measured one pass per submit with 4 draws per timestamped pass. The fragment shader is already lean, about 120 ALU ops per sky pixel, and every block in the X-ray below is only 5–10 ops. Of the 11 candidates I measured, two exact optimizations shipped cleanly with zero parity loss, while the other 9 were neutral, non-exact, or slower on Metal 3.

1. **Conservative, exact shadow-plate u-band pre-reject (`sky.wgsl`):** Placed before `sqrt(dp)` in the Scheme A (`squares`) plate block. Every point on the plate cylinder is at least `tMin = max(rc - pOverR, 0)` along the unit ray. Along the ray, `|ppY| >= t*|dir.y| - |u0OverR|`, and the band half-width is `zp + max(1.1*pixAng*t, 1e-5) <= zp + 1e-5 + 1.1*pixAng*t`. So when `(|dir.y| - 1.1*pixAng) * tMin > zp + 1e-5 + |u0OverR|`, neither the near nor the far plate can pass `abs(ppY) < zp + uAA`, and the block can be skipped with identical output.
2. **Deferred rim-wall azimuth `wallPhi` (`sky.wgsl`):** Removed `var wallPhi` from the inside/outside rim-wall hit loops (`skySafeAtan2(wqx, -wqz)` previously executed on every ray crossing the wall test and carried a live register across the loops and optical-depth block), and instead evaluate `wallPhi = skySafeAtan2(tWall * dir.x, -(tWall * dir.z - rc))` strictly inside `if (hitWall)` using the same operands.

## Method

- Harness: a scratch Playwright + Vite page, kept outside the repo. It instantiates two real `SkyPass` objects through a device proxy that swaps the shader source. Pass A gets the `origin/main` `sky.wgsl` + `artificial.wgsl.ts`; pass B gets the branch or a candidate. Both receive real `FrameUniformWriter` + `skyLightFill` uniforms and the procedural stand-in overview. Pipelines and bind groups are captured from `SkyPass.encode` through a fake `sharedColorPass`.
- Timing: paired ABBA/BAAB quartets with one render pass per submit, awaited before the next submit. Each timestamped pass contains 4 draws, and the result is reported in ms per draw. This replaced my first harness, which put 32 timestamped passes in one submit. Those passes overlapped on TBDR: the self-check showed `min +90%`, so I threw those numbers away. With the fixed harness, the self-check (A vs A) lands within `±0.4%` on median and min.
- Scenes, all at `loadOp: 'load'` against a depth buffer cleared to `0`:
  - `great` noon, eclipse (looking up at the plates), and night
  - `orbital` dusk
  - `artificial` axis-line (on `great`) and track-sun (on `small`)
  - `small` rim wall
  - `great` noon with the lower half depth-occluded (`50z`, early-Z check)
  - `small` with the camera outside the rim walls (`|u0Norm| > 1`)
- Parity: raw `rgba16float` readback at 640x360 for every scene (bitDiffs, maxAbs, meanAbs, % px > 1e-3 / 1e-4). Each scene's mean value is also reported, to show the frame is not empty. Before taking the GPU lock, I checked every candidate's WGSL compile and parity on SwiftShader (`--disable-gpu --use-webgpu-adapter=swiftshader`).
- Every Metal 3 run used the serialized `[gpu-lock]` FIFO on the board, with headless Chrome for Testing reporting the adapter as `apple metal-3`. `0` WebGPU uncaptured or validation errors in every run.

## Baseline and X-ray (1440p, median ms per draw, `origin/main`)

| scene | base | no stars | no galactic band | no star layer 2 | no star layer 1 | no near-atmos | no far-atmos | no rim-wall test | no plates | no glare | no arch shading |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| great-noon | 0.112 | -19.7% | -8.0% | -6.3% | -5.2% | -8.8% | -2.4% | -8.0% | -8.2% | (noisy) | -9.6% |
| great-eclipse | 0.129 | -25.6% | -10.7% | -7.4% | -10.7% | -7.0% | -0.6% | -7.0% | -10.7% | -11.6% | -1.6% |
| great-night | 0.111 | -21.2% | -7.2% | -7.1% | -5.4% | -8.9% | -2.9% | -8.2% | -8.4% | -4.1% | -9.4% |
| orbital-dusk | 0.100 | -17.8% | -5.7% | -5.0% | -4.1% | -10.3% | -5.3% | -11.0% | -0.3% | -0.1% | -8.3% |
| art-track-sun | 0.122 | -5.7% | -1.8% | -1.7% | -1.4% | -9.0% | -4.0% | -19.4% | -0.1% | +0.1% | -7.6% |

(Each column removes one block. The outputs differ, so these are cost shares, not candidates.)

Stars still run at noon because `starFade` keeps about 25% visibility in daylight. That is the design, so I left it.

## Candidates measured (ABBA vs `origin/main`, 1080p + 1440p, `n = 20` passes per arm)

Parity is measured on Metal 3 unless marked SwiftShader. Speed is the range of median deltas, with min deltas in brackets. The first scene of a run is sometimes noisy on the median; its min is given where that happened.

| candidate | parity | result |
| --- | --- | --- |
| **plate u-band pre-reject (shipped)** | **bit-exact** (`0` bitDiffs, 9 scenes, Metal 3 + SwiftShader) | **eclipse `-2.4%` med / `-2.6%` min (1440p), `-2.5%/-2.8%` (1080p)**; other scenes within `±0.6%` |
| **defer rim-wall `wallPhi` into `if (hitWall)` (shipped, atop plate pre-reject)** | **bit-exact** (`0` bitDiffs, 9 scenes, Metal 3 + SwiftShader) | **eclipse `-2.9%` med / `-3.0%..-3.3%` min (`1080p`/`1440p`), `small-outside -1.4% / -1.2%`**, other scenes neutral/negative (`-1.0%..+0.6%`) |
| disjoint-register star/surface reorder (`p-disjoint`, algebraic `shaded * cov + stars * (1 - cov)`) | `0` bitDiffs on Metal (`1` bitDiff `6.1e-5` on SwiftShader `great-night`) | mixed: `small-rim -1.9%/-1.7%`, `great-noon-50z +0.3%..+0.8%` (exact `mix` variant `p-disjointx` `+1.4%..+4.0%` slower); dropped |
| tau: reuse the ring-hit `sqrt` for the far-arch optical depth, skip wall-only math | bit-exact on SwiftShader; **not on Metal** (eclipse maxAbs `0.142`, `0.0048%` px > 1e-3) | `-0.7%..+0.6%`: the compiler already shares it; dropped |
| galactic-band dust `atan2` replaced by an odd minimax polynomial | maxAbs ≤ `1.22e-4`, `0%` > 1e-3 | `-0.6%..+0.6%` |
| all `skySafeAtan2` replaced by the polynomial | maxAbs ≤ `4.88e-4`, `0%` > 1e-3 | `-0.9%..+0.5%` (1080p great-noon med `-12.3%` but min `-0.3%`: noise) |
| `inverseSqrt` for the arch normal and the squares sun direction | bit-exact on Metal | `-0.5%..+0.5%` (1080p great-noon med `-6.3%` but min `+0.3%`: noise) |
| track-sun `fastAcos` outside the cone (exact `acos` inside) | maxAbs ≤ `3.05e-5` | `-0.8%..+0.9%` on the scenes it touches (`+0.6%/+0.9%` on art-track-sun) |
| value noise sharing one `hash21` linear term (u32 wrap) | bit-exact on SwiftShader | `-1.2%..+0.0%` (1440p only; great-noon med `+21.8%` but min `-0.1%`: noise) |
| one merged inside/outside rim-wall loop | bit-exact on SwiftShader | **`+1.6%..+4.3%` slower**, dropped |
| one shared `evalSkySurfaceLight` call site (wall + arch) | bit-exact on SwiftShader | **`+1.8%..+3.2%` slower**, dropped |

Also dropped: `inverseSqrt` for the per-pixel view direction. It moves star cells across hash boundaries, giving maxAbs `0.156` on eclipse.

## Final verification (`origin/main` vs branch, Metal 3, `n = 32` passes per arm, 4 draws per pass)

| scene | 1080p med | Δ | 1080p min Δ | 1440p med | Δ | 1440p min Δ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| great-noon | 0.065 → 0.065 | -0.7% | -0.3% | 0.113 → 0.113 | -0.2% | -0.1% |
| **great-eclipse** | **0.075 → 0.072** | **-2.9%** | **-3.3%** | **0.129 → 0.125** | **-2.9%** | **-3.1%** |
| great-night | 0.064 → 0.064 | -0.4% | -0.4% | 0.111 → 0.111 | -0.2% | -0.2% |
| orbital-dusk | 0.058 → 0.058 | -0.3% | -0.6% | 0.100 → 0.100 | -0.5% | -0.6% |
| art-axis-day | 0.072 → 0.072 | +0.1% | -0.2% | 0.122 → 0.122 | -0.2% | -0.4% |
| art-track-sun | 0.071 → 0.071 | +0.3% | +0.2% | 0.122 → 0.122 | +0.4% | +0.2% |
| small-rim | 0.061 → 0.061 | -0.2% | -0.6% | 0.106 → 0.105 | -0.5% | -0.4% |
| great-noon-50z | 0.037 → 0.037 | -0.4% | -1.3% | 0.063 → 0.063 | -0.2% | -0.1% |
| **small-outside** | **0.065 → 0.064** | **-1.6%** | **-1.6%** | **0.114 → 0.113** | **-0.9%** | **-1.3%** |

- `rgba16float` parity at 640x360: **`0` bitDiffs, maxAbs `0`** in all 9 scenes on both Apple Metal 3 and SwiftShader, with mean values `0.0066–0.3507`. (Note: `@light` ran a brief final overlap `#5232-#5234` during early parity/warmup; the paired ABBA deltas match the uncontended `#5204` `p-wallphi` run within `0.1–0.4%`.)
- `chromium-isolated` on Metal 3: `src/sky/pass.browser.test.ts` **`10/10`** and `src/sky/artificial/artificial.browser.test.ts` **`1/1`** (`2/2` files, `11/11` tests) PASS. The goldens report `great-night 0.74%` and `tuned-night 1.32%` of pixels differing; main's shader gives the same numbers on this machine.

## Tests added (`packages/render/src/sky/guards.test.ts`)

- A WGSL wiring check: `plateBandReject` is computed before `if (dp > 0.0 && !plateBandReject)`, which comes before `sqrt(dp)`.
- A randomised f64 property test (`100,000` rays over `great`/`orbital`/`tuned`/`small`/`bishop`, half of them aimed near the plate plane). Whenever the pre-reject fires, neither plate hit may pass `abs(ppY) < zp + uAA`. It also asserts that the reject actually fires (`> 10,000`) and that real band candidates are sampled (`> 100`). A mutated bound (`tMin = rc`) makes the test fail.
- A rim-wall azimuth deferral check asserting `var wallPhi` and per-loop `wallPhi = skySafeAtan2(...)` assignments are absent while `if (hitWall)` computes `wallPhi` directly from `tWall`.

## Off-GPU checks

- `npx biome check packages/render/src/sky/`: `23` files, no fixes.
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node`: **`144/144` files, `931/931` tests** PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm turbo run typecheck lint --affected`: **`26/26`**.
- `pnpm --filter @arcward/web build`: PASS (`647 ms`).

## Left unfinished / notes

- Starfield (about 20%), near-atmos (about 9%) and the rim-wall hit test (about 8%) are the largest remaining shares. Each is small per pixel. Exact restructurings of them measured as neutral or slower on Metal 3, so the next lever would be a design change, such as reducing daytime star visibility. That is Paul's call, not a perf task.
- The timings are for a standalone pass with `loadOp: 'load'`. In production `SkyPass` coalesces into the shared opaque TBDR pass, so the per-draw ALU share is, if anything, larger than shown here.
