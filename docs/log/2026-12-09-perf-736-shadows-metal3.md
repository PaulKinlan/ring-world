# 2026-12-09 — `shadowAt` on Apple Metal 3: loop-free heightfield levels and cascade pick (`Refs #736`)

Tool: `[antigravity opus-5.5-high]` (began the session on `gemini-flash-next`, switched on low quota). Branch `antigravity/perf-736-shadows-metal3`.

## What changed

`packages/render/src/shadows/shadow-sample.wgsl`, the shared `shadowAt(worldPos, normal)` include that terrain, trees, groundcover, water and models evaluate on every lit pixel of bare `/`:

1. **`shadowHeightfieldAt`**: the `for (var i = 0; i < count; i++)` loop over the 8 height-field levels is replaced by eight `if (!done && count > k) { done = shadowHfStep(k, ringPos, &acc); }` steps with constant `k`. `shadowHfStep` holds the old loop body unchanged: the same residency test, the coverage test before the `shadowHf` fetch, the same blend and the same `weight <= 0.001` stop. The operations and their order are the same; the only difference is that the level index is a constant.
2. **`shadowCascadesAt`**: the scan for the first cascade whose far distance is beyond the point is now a fixed chain of compares (`i = count`, then `count - 1`, `2`, `1`, `0` when `dist < cascadeFar[k]`, then return lit if none matched). This gives the same index as the scan for any `cascadeFar`, monotonic or not. The fade and blend code after it is unchanged.

The uniform layout (`ShadowUniforms`, 448 B), the bindings, and every function signature that other passes or `workbench.ts` call (`shadowAt`, `shadowRingOffset`, `shadowHfLevel`, `shadowHfSampleLevel`, `shadowCascadeOne`) are unchanged.

`packages/render/src/shadows/lifecycle.test.ts` gains two Node tests. The first pins the structure: `shadowHeightfieldAt` and `shadowCascadesAt` contain no `for`, and the steps visit levels `0..7` once each, in order. The second checks the loop-free cascade pick against the old scan on 20,000 cases (count 1–4, monotonic and shuffled `cascadeFar`, boundary distances).

## How it was measured

These are scratch harnesses, not committed: a Vite page plus Playwright, `--headless`, `--enable-unsafe-webgpu`, run under the swarm's serialized `[gpu-lock]`. The page builds a real `ShadowsPass` (`HeightfieldPart` with all 8 levels resident from a `FunctionTerrainSource` ridge field, `CascadeShadowPart` with a 600-card tree caster field, contact shadows enabled through `ShadowResources.setContactShadow`). It then draws one fullscreen `rgba16float` triangle per variant that evaluates `shadowAt` on a camera-relative point spanning 4 m to 12 km. The sun is low (`view.timeS = 18500`), so the height field shades 52% of pixels and the cascades 27%.

Timing: GPU timestamp queries, **one render pass per submit** (several timestamped passes in one submit overlap on TBDR). ABBA quartets, 3 warm-up plus 16 recorded, median of the per-quartet A and B means. A V0-vs-V0 self-check after warm-up read `-0.07%` and `+0.02%`. Before any GPU slot, every harness change was validated end-to-end on SwiftShader (`--use-webgpu-adapter=swiftshader`), which needs no GPU lock.

Adapter: `apple` / `metal-3`.

### Where `shadowAt` spends its time (1440p, fullscreen; median ms above a null shader)

| Part | ms |
| --- | --- |
| whole `shadowAt` (origin/main) | `+0.34` (low sun) / `+0.40..0.46` (zenith sun) |
| `shadowHeightfieldAt` | `+0.27` (low sun) / `+0.195` (zenith sun) |
| of which `shadowRingPos` alone | `+0.05` |
| `shadowHeightfieldAt` without the `shadowHf` fetch | `+0.26` |
| `shadowCascadesAt` | `+0.12..0.13` |
| `shadowCloudAt` (no cloud map: white view) | `+0.014` |
| `shadowContactAt` | `+0.023` |

So the height-field cost is the dynamic 8-level loop, not the texture fetch.

### Result (origin/main `shadow-sample.wgsl` vs this branch)

| Scene | origin/main | branch | change | parity (`rgba16float`) |
| --- | --- | --- | --- | --- |
| 1440p fullscreen `shadowAt` | `0.3246 ms` | `0.2718 ms` | **`-16.3%`** | 6 / 3,686,400 px differ, maxAbs `4.9e-4`, `0` px > 1e-3 |
| 1080p fullscreen `shadowAt` | `0.1874 ms` | `0.1573 ms` | **`-16.1%`** | **`0` bitDiffs** / 2,073,600 |
| 1440p, reversed order (branch as A) | | | `+15.3%` (hf only) / `+20.6%` (both) for main | same |

Split: unrolling the height-field levels alone gives `-13.5%` (1440p) and `-13.2%` (1080p) on the whole of `shadowAt` (`-21%` on the height field alone). The loop-free cascade pick adds about `-3.7` points on top. The 6 differing pixels are one f16 ulp at values near 1, from the Metal compiler contracting multiply-adds differently once the indices are constants. In an isolated cascades-only render, the cascade pick changed 102 px by up to `1.46e-3` (0.003% of pixels, the same contraction effect at PCF edges). In the full `shadowAt` those pixels are masked, and no pixel moves by more than 1e-3.

### Tried and dropped (measured on Metal 3, same harness)

- An "exact ALU" rewrite: `tan`-free `shadowRingPos`, hoisted uv bias plus an early level exit, `sqrt`-free cascade distance compares, affine `mat4x3` cascade/cloud/contact transforms, unrolled 3x3 PCF. It was bit-exact but `+1.8%..+2.0%` **slower**.
- A `tan`-free ring transform on its own: `-1.3%`, within noise. 12 px differ.
- Gather-based 3x3 PCF (4 `textureGatherCompare` with separable `[1-f, 1, 1, f]` weights instead of 9 filtered taps): `-5.0%`/`-4.2%`, but not exact (12 px > 1e-3, maxAbs `1.46e-3`). Hardware bilinear weights use fewer fraction bits.
- A cloud-map gate on a spare uniform lane: `-1.4%` against the exact-ALU variant and `+0.6%` against main, inside noise for a uniform-layout change.
- Contact shadows (`contact.wgsl`): `clip += step` with early clip-space exits was `-0.5%`/`+1.2%` at `16x4` and `-2.5%` at `8x8`, but 27–74 px changed by up to 255 levels. Not kept.

## Checks

- Metal 3 `chromium-isolated`: `src/shadows/*.browser.test.ts` `5/5` files, `21/21` tests. `src/{terrain,groundcover,trees}/pass.browser.test.ts` plus `src/frame/hifi.browser.test.ts` `4/4` files, `41/41` tests (terrain golden included).
- Node: `@arcward/render --project node` `144/144` files, `930/930` tests (`src/shadows` `7/7`, `70/70`). `@arcward/render tsc --noEmit` passes. `biome check packages/render/src/shadows` checks 29 files with 0 fixes. `turbo run typecheck lint --affected` passes `26/26`. `@arcward/web build` passes. `node tools/check/src/cli.ts` passes.

No edits to `shadows/*.browser.test.ts` (reserved for `#2105`), `packages/*/src/index.ts`, `public.ts`, `packages/core`, workflows or the lockfile. No `performance.now()` in tests.

## Left for later

- The cascade 3x3 PCF is now the largest part (`~0.13 ms` at 1440p). The only clear win found (gather PCF, `-5%`) is not exact, so it would need a decision on whether `~1.5e-3` shadow-edge differences are acceptable.
- `workbench.ts` has its own copy of the old loops for its debug view. It is not on the game path and was left alone.
