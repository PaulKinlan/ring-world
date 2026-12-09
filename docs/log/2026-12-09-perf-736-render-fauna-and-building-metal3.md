# 2026-12-09: FaunaPass and BuildingPass on Apple Metal 3 (perf #736)

Tool: `[antigravity gemini-flash-next]`, later switched to `opus-5.5-high` for quota. Swarm worker `player-controller`.
Branch: `antigravity/perf-736-render-fauna-and-building-metal3`, from `origin/main@e93a9cd0`.

## What changed

Owned files: `packages/render/src/fauna/{fauna.wgsl,pass.ts,fauna.test.ts}` and
`packages/render/src/building/{building.wgsl,building.test.ts}`. Not touched:
`building/pass.browser.test.ts`, `packages/render/src/index.ts`, `packages/core`, `pnpm-lock.yaml`.

### Both shaders

1. **The fragment `discard` is gone, so Early-Z and HSR work again.** `distFade <= 0.01` was
   tested per fragment and then discarded. That value is constant across an instance, so
   the vertex shader now sends a collapsed instance to an off-screen clip position
   (`vec4(2, 2, 2, 1)`) and returns early. The fragment shader has no `discard`. On Apple
   TBDR, a `discard` anywhere in an opaque pipeline turns off hidden-surface removal for
   every fragment of that pipeline. This was the largest single gain (Round 1: `-5.1%`
   for building, `-4.1%` for fauna, from this change alone).
2. **One trig evaluation for position and normal.** The vertex shaders called
   `cylinderCamRelPos(...)` and also `cylinderRotateNormal(...)` on the same
   `(worldDs, ring.x)`, so `theta`, `sincSafe` and the half-angle terms ran twice per
   vertex. These are now inlined once, using the same formulas as `wgsl/cylinder.ts`.
3. **`ambientAt` only runs when ambient is on.** It now also requires
   `ambientSampleParams.x > 0.0`, the uniform switch that is already there.
4. **The flat-normal re-normalize in the fragment shader is skipped.** Every mesh normal in
   `meshes.ts` is a flat, unit-length face normal, and the vertex shader normalizes it
   after rotation, keeping its `nLen2 > 1e-8` / `nLen > 1e-6` zero-length guards. The
   fragment shader uses `in.worldNormal` as it arrives.
5. **The `matMeta` varying is smaller.** `distFade` no longer goes to the fragment stage:
   building `vec4 -> vec3`, fauna `vec3 -> vec2`.

### Building only

- `shadowAt` (cascades, heightfield, contact) only runs when the pixel can take light:
  `ndotl > 0`, or a specular term is possible. The test is
  `dot(N,L) + dot(N,V) > 0 || |L+V|^2 <= 1e-8`, which is the exact sign condition for
  `dot(N, normalize(L+V)) > 0`. The half vector, its `inverseSqrt` and the `pow` are only
  computed inside `sh > 0`.
- The `sin()` hash for weathering speckle only runs when `matMeta.y > 1e-4`; otherwise
  `weatherDarken` is `1.0`. This is exact only for `y = 0`. For `0 < y <= 1e-4`, main gave
  `1 - y * 0.24 * s`, which differs from 1.0 by at most `2.4e-5`, below fp16 resolution
  near 1.
- Not exact by construction either:
  - Direct light and specular are skipped when `sunVis` is in `(0, 1e-5]`. Main added a
    tiny nonzero term there.
  - The direct and specular products are re-associated
    (`ndotl * 1.9 * sunLit` against main's `ndotl * 1.9 * sunVis * sh`).
  - The fragment shader trusts the interpolated normal without re-normalizing it.
  All of this is why the Building result below is reported as fp16 parity on Metal 3,
  not as bit-exact.

### Fauna only

- `shadowAt` is skipped when `dot(N, L) <= -0.35`, where both the `ndotl` and the wrap
  terms are already zero.
- In `animateLocalPos`, the `phase + PI` leg offsets now use a `signFlip` select
  (`sin(p + PI) = -sin(p)`, `max(0, cos(p + PI)) = max(0, -cos(p))`), which removes the
  mutable `var` phase. The shoaler fin uses the same identity.
- `inverseSqrt` replaces `length` plus a divide in normal and sun normalization. The
  `nLen > 1e-6` / `sunLen > 1e-6` guards are kept.

### `FaunaPass` CPU (`fauna/pass.ts`)

- The `fauna-params` uniform is now only written when it changes, matching `BuildingPass`:
  `#paramsData.fill(NaN)` in `init()`, and `queue.writeBuffer` only when
  `animTime`/`motionScale`/`drawDist` differ. With reduced motion on, or with time paused,
  no redundant writes are made.
- Both passes compare against `Math.fround(...)` values. `#paramsData` is a
  `Float32Array`, so comparing it with raw f64 values missed the cache on every frame for
  any value that is not exact in f32. For example, `BuildingPass` `fadeStart` at the default
  240 m is 211.2 m, so main re-uploaded `building-params` every frame. The audit of `#2203`
  caught this.

## Measurements (Apple M4 Pro, Metal 3, `--headless` Chromium)

Harness: a scratch ABBA-quartet probe, not committed (`brain/.../scratch/ablate-page.ts`).
It uses the real `ShadowResources` (4 cascades, 8 heightfield levels), `AmbientResources`
with GTAO on, an oblique afternoon star, the same packed instance batches as the passes,
and pipelines built with `composeWgsl(FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL,
shadowAtWgsl(1), ambientSampleWgsl(2), body)`. Each sample is an
`enc(A,B)` + `enc(B,A)` quartet, timed with timestamp queries, so the bias of the first
pass in an encoder against the second cancels out. Medians come from `n=16` quartets.
Baseline A is the `origin/main` WGSL text (`git show origin/main:...`). Variant B is the
committed branch WGSL. All runs reported `validationError = null`.

| Pass | Scene | origin/main | branch | delta |
| --- | --- | ---: | ---: | ---: |
| Building | 1080p lit + shadows | 0.3184 ms | 0.2795 ms | **-10.35%** |
| Building | 1440p lit + shadows | 0.4024 ms | 0.3540 ms | **-11.35%** |
| Building | 1440p with terrain occluder | 0.2476 ms | 0.2263 ms | **-8.09%** |
| Fauna | 1080p lit + shadows | 0.1613 ms | 0.1411 ms | **-12.38%** |
| Fauna | 1440p lit + shadows | 0.2293 ms | 0.1980 ms | **-13.36%** |
| Fauna | 1440p with terrain occluder | 0.1640 ms | 0.1489 ms | **-9.26%** |

`rgba16float` parity at `960x540` (`2,073,600` half floats):

- Building: **`bitDiffs = 0`, `maxAbs = 0`**: identical fp16 output on Metal 3 in this
  scene. This is measured, not exact by construction. The fragment shader no longer
  re-normalizes the interpolated normal, the cylinder math is inlined, and the specular
  half-vector is computed in a different order, so f32 intermediates can differ on other
  drivers or scenes.
- Fauna: `bitDiffs = 23` (`0.0011%`), **`diffGt1e3 = 0`**, `maxAbs = 9.766e-4` (1 fp16 ulp in
  `[1, 2)`). The differences come from the `sin(p + PI)` to `-sin(p)` rewrite, `inverseSqrt`
  against `1/length`, and the skipped re-normalize.

Variants measured on the way (1440p lit + shadows, against origin/main, same harness):

- Building: `B_opt` -9.9% to -11.2%. `B_opt2` (defer the half vector) -11.17%. `B_opt3`
  (`B_opt2` plus trusting the flat normal) **-11.67%**, which is the one shipped.
- Fauna: `F_opt` -12.8% to -13.1%. `F_opt2` (`inverseSqrt`) -12.91%. `F_opt3` (`F_opt2`
  plus trusting the flat normal) **-13.81%**, which is the one shipped.

The in-tree browser tests (`chromium-isolated`, Metal 3) measure the standalone pass with an
empty shadow and ambient environment, so they mostly see vertex and overhead cost:

- Before (origin/main): `gpu.building` 1080p `p50=0.0848 ms`, 1440p `p50=0.2135 ms`.
  `gpu.fauna` 1080p `p50=0.0693 ms`, 1440p `p50=0.1500 ms`.
- After (branch): `gpu.building` 1080p `p50=0.0521 ms`, 1440p `p50=0.0708 ms`.
  `gpu.fauna` 1080p `p50=0.0454 ms`, 1440p `p50=0.0489 ms`.

These come from separate single runs with `n=16`, so they are noisier than the ABBA numbers.

## Verification

- `pnpm --filter @arcward/render exec vitest --project chromium-isolated run src/fauna/pass.browser.test.ts src/building/pass.browser.test.ts`: `2/2` files, `5/5` tests PASS on Metal 3.
- `pnpm --filter @arcward/render exec vitest --project node run`: `139/139` files, `911/911` tests PASS.
- New Node tests:
  - `fauna.test.ts`: `fauna-params` writes are cached. Reduced motion and draw distance
    each invalidate the cache once. A paused clock at `0.1 s` (not exact in f32) still hits
    the cache. `destroy()` then `init()` re-uploads.
  - `building.test.ts`: unchanged params with the 211.2 m `fadeStart` hit the cache.
  - Shader text checks in both packages: no `discard;`, the VS `if (distFade <= 0.01)`
    cull, the `ambientSampleParams.x > 0.0` gate, and the fauna `rawNdotL > -0.35` and
    building `matMeta.y > 1e-4` gates. Every existing guard substring is still present.
- `npx biome check` (0 fixes), `pnpm --filter @arcward/render exec tsc --noEmit`, `node tools/check/src/cli.ts`, `pnpm exec turbo run typecheck lint --affected`, `pnpm --filter @arcward/web run build`: all PASS.
- No raw `performance.now()` in any test file.

## Left for later

- The shadow-source early-out that `worldgen-terrain` measured (`#4983`, `-3.2%` in
  groundcover) belongs in the shared `shadows/shadow-sample.wgsl` (owned by `light`). It
  would add to these gains, because both passes call `shadowAt`.
