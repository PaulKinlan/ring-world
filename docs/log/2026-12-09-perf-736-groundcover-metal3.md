# 2026-12-09 perf-736: GroundCoverPass on Apple Metal 3

Tool: Antigravity (`worldgen-terrain`, Gemini Flash Next, then Claude Opus 5.5 after a low-quota switch).
Branch: `antigravity/perf-736-groundcover-metal3`. Refs #736.

## What changed

All edits are in `packages/render/src/groundcover/`. Nothing in `pass.browser.test.ts` (#2078),
`vegetation-look/`, `shadows/`, `ambient/`, `index.ts` or `packages/core` changed.

1. **Scatter frustum cull (`scatter.wgsl`).** New `sphereOutsideView(toRoot, groundH, dh, radiusM)`
   tests a bounding sphere round each cell root against the camera plane and the four side planes
   of `frame.viewProj`. There is no far plane because the projection is reversed-Z infinite. The
   existing azimuth cone ignores pitch, so cells under or over the view used to reach the draw.
   - Rocks use `radiusM * 1.6 + 0.25`, which bounds the stretched (<= 1.32), sculpted shell.
   - Clumps use `1.6 + 2.0 * cellHeightM`. Blades reach 1.16 x cell height, lean with local and
     shared wind, and fan 0.13 m round the root.
   - A degenerate (zero) view matrix never culls. Groundcover casts no shadow maps, so dropping
     off-screen instances has no effect outside the view.
2. **Blade-specialised `shadeFoliage` (`pass.ts`, `@gc-foliage-begin`..`@gc-foliage-end`).** In
   the lit block, N, V and L are already unit vectors, and dot(N,V), dot(N,L), dot(V,L) and
   |V+L| are already computed. The inline copy therefore drops the three re-normalisations, the
   half vector and the back vector:
   - `|L + 0.35 N|^2 = 1.1225 + 0.7 dot(N, L)`, which is >= 0.4225, so no fallback is needed.
   - The highlight and the sheen share one `inverseSqrt(|V+L|^2)`.
   - The rare second normal flip (`dot(N, V) < 0` after the z clamp) is kept.
   - `foliageTransmissionTint` and `FOLIAGE_INV_PI` still come from `foliage.wgsl`.
   - A new `pass.test.ts` case pins the `shadeFoliage` terms the copy depends on. If someone edits
     `foliage.wgsl`, that test fails and names the block to update.
3. **Earlier work on this branch.** `groundcover.wgsl`, `rock.wgsl` and the prepass in `pass.ts`:
   - the `sincSafe` polynomial now covers |x| < 0.2;
   - the blade trig wind is skipped when the wind strength is a uniform zero;
   - the constant `bladeLocalN` length is replaced by a `select`;
   - the algebraic `|V+L|^2` and `dot(N, H)`;
   - the rock divides by `radiusM` once, does not re-normalise `worldN`, and runs diffuse and
     specular only when `sh > 0 && ndotl > 0`.

Tried and dropped:
- **Gating `ambientAt` on `ambientSampleParams.x`.** No gain.
- **A uniform early-out in front of `shadowAt` when every shadow source is off.** It measured
  color `0.4108 -> 0.3976 ms` with `0` bitDiffs, but it belongs inside the shared
  `shadow-sample.wgsl`, so I handed it to `@light` on the board instead of copying shadow internals
  into groundcover.

## Measurements (after the final edit)

Apple M4 Pro, Metal 3, headless Chromium. GPU timestamps, median of paired rounds. `origin/main`
WGSL (scatter, lit, prepass, rock) is rebuilt from `git show` and run against the branch in the
same device (`probe-gc-ab.mts`).

| Scene | Prepass ms (main -> branch) | Color ms (main -> branch) | max abs diff | px > 1e-3 |
| --- | --- | --- | --- | --- |
| calib main vs main, 1440p | 0.2191 -> 0.2154 (-1.7%) | 0.2624 -> 0.2635 (+0.4%) | 0 | 0% |
| day high, 1080p | 0.2035 -> 0.1892 (-7.1%) | 0.2014 -> 0.1832 (-9.0%) | 0.000977 | 0% |
| day high, 1440p | 0.2797 -> 0.2640 (-5.6%) | 0.3382 -> 0.3157 (-6.6%) | 0.001953 | 0.0001% |
| night high, 1080p | 0.1867 -> 0.1769 (-5.2%) | 0.1598 -> 0.1511 (-5.4%) | 0.000004 | 0% |

The calibration row is the noise floor (about 2%).

Parity against the `origin/main` `rgba16float` captures saved before any change
(`probe-gc-metal3.mts --mode=compare`). `litPx` counts non-empty pixels, so none of these
comparisons is empty.

| Scene | Clumps / rocks (main -> branch) | max abs diff | px > 1e-3 | litPx |
| --- | --- | --- | --- | --- |
| day low, 1080p | 1,395 / 81 -> 1,296 / 71 | 0.001953 | 0.0002% | 125,585 |
| day high, 1080p | 6,019 / 664 -> 5,312 / 571 | 0.000977 | 0% | 183,671 |
| rock high, 1080p | 5,156 / 44 -> 4,287 / 32 | 0.000977 | 0% | 41,888 |
| night high, 1080p | not recorded -> 5,312 / 571 | 0.000004 | 0% | 67,530 |

Before the final edits, a single-run 1440p X-ray (`probe-gc-xray2.mts`) gave the specialised
foliage alone as color `0.3051 -> 0.2933 ms`, with 111 channels differing by at most 0.000977.

## Checks (after the final edit)

- `vitest --project chromium-isolated src/groundcover/pass.browser.test.ts`: 9/9 on Metal 3.
- `vitest --project chromium-isolated` on `ambient/wiring`, `shadows/lit-wiring` and
  `frame/hifi` browser tests: 3 files, 11/11.
- `vitest --project node src/groundcover/`: 4 files, 24/24. `@arcward/render` Node: 132 files,
  875/875.
- `biome check packages/render/src/groundcover/`, `@arcward/render tsc --noEmit`,
  `node tools/check/src/cli.ts`, `turbo run typecheck lint --affected` (22/22) and
  `@arcward/web build`: all pass.

## Left open

- The `shadowAt` all-sources-off early-out, for `@light`'s `shadow-sample.wgsl` task.
- The vertex shader is still the larger cost. Earlier X-rays put shared wind (`windAt`, three
  noise octaves per vertex) at about 0.07 ms of prepass plus color at 1440p. Moving the per-root
  wind sample into the scatter output would need a `ClumpInstance` layout change and a check that
  the #535 rebase test still passes.
