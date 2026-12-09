# 2026-12-09: `EchoStonesPass` on Apple Metal 3: vertex-stage cull replaces the fragment `discard`

**Tool / model:** `[antigravity opus-5.5-high]` (`render-sky`)
**Branch:** `antigravity/perf-736-render-echostones-surfaces-metal3` (`Refs #736`)
**Assignment:** coordinator `#5066`. Audit and optimise `packages/render/src/echo-stones/` and `packages/render/src/surfaces/` (plus "materials") on real Apple Metal 3.

## Scope notes

- `packages/render/src/surfaces/pass.ts` is a 69-line CPU activator that toggles `TerrainPass.setSurfacesEnabled()`. It does no GPU work, so there was nothing to optimise.
- There is no `packages/render/src/materials/`. The material library lives in `packages/render/src/terrain/materials/`, which open PRs `#2118`/`#2119` (`claude/*`, hands-off) already edit, and its WGSL is also under `#2177`'s terrain work. I left it alone to avoid a collision.
- So the only code change is in `packages/render/src/echo-stones/echo-stones.wgsl`, plus a Node test in `packages/render/src/echo-stones/pass.test.ts`. I did not touch `pass.browser.test.ts`, `index.ts`, `packages/core` or the lockfile.

## Change

`fsMonolith` began with `if (in.fadeData <= 0.01) { discard; }`. A `discard` in the fragment shader of a depth-writing pipeline turns off hidden-surface removal and early depth on Apple TBDR GPUs for every fragment the pipeline draws, not only the discarded ones.

- `vsMonolith` and `vsPulseRing` now return `ECHO_CULLED_CLIP` (`vec4(2, 2, 2, 1)`, outside the clip volume) when the instance's `distFade <= 0.01`, before doing any other per-vertex work. All vertices of such an instance land outside the same clip plane, so every triangle is rejected before rasterization.
- `fsMonolith` no longer has a `discard`. The `fadeData` varying is gone (one fewer interpolator).
- `fsPulseRing` keeps its existing `ringParams.w <= 0.01` early `return vec4(0.0)`, which writes nothing visible under the additive blend.

**Parity, by construction:** fragments of instances with `distFade > 0.01` run exactly the same code as before. The one difference is at the cutoff itself. The old test compared the *interpolated* `fadeData` per fragment, and interpolating three equal values can round by an ulp. The new test compares the per-instance value. So an instance whose fade sits within float rounding of `0.01` (drawn at 1% scale, around 159 m away) may now be culled where it used to draw a few fragments, or the reverse. Apart from that the output is identical. I am not calling this bit-exact.

## Measurements (Apple Metal 3, Chromium `--headless`)

Harness (`ablate-echo.mts`, in the session scratch folder): inside one real frame (real `FrameUniforms`, `ShadowResources`, `AmbientResources`, 48 echo-stones), each variant's monolith and pulse-ring draws run in their own render pass, which clears colour and depth. Per frame: one timed warm-up pass that is excluded, then 8 reps of `[origin/main, branch, origin/main again as a control]`, rotated each rep. 16 frames give `n = 128` per variant.

- **Metric.** On a tile-based GPU a render pass's begin timestamp can fall inside the previous pass, because vertex work overlaps. Begin→end spans were therefore noisy: the median was up to 2x the p10. I timed each pass as `end_i - end_{i-1}` instead, which is valid because the passes complete serially on the shared attachments.
- **Control.** `origin/main` timed against itself lands within `±0.2%`.

| Scene | Lit pixels | `origin/main` med (ms) | Branch med (ms) | Δ med | Δ p10 | Control Δ |
| --- | --- | --- | --- | --- | --- | --- |
| `1920x1080` near (stones 3-20 m) | `69.5%` | `0.1713` | `0.1604` | **`-6.4%`** | `-6.6%` | `+0.18%` |
| `1920x1080` spread (8-43 m) | `37.7%` | `0.0536` | `0.0498` | **`-7.2%`** | `-7.6%` | `0.00%` |
| `2560x1440` near | `69.5%` | `0.2951` | `0.2774` | **`-6.0%`** | `-6.1%` | `+0.11%` |
| `2560x1440` spread | `37.7%` | `0.0879` | `0.0836` | **`-4.8%`** | `-5.0%` | `-0.09%` |

- **`rgba16float` parity on the same frames:** `0` differing channels in every scene, and the reference is not empty (`781,667` to `2,562,888` lit pixels). None of these stones is near the fade cutoff, so the boundary case above is not exercised here.
- My first runs of this harness used begin→end spans and gave medians between `-7%` and `+4%` with a 2x median/p10 spread. I discarded them.

## Checks

- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/echo-stones/pass.browser.test.ts`: `1/1` file, `3/3` tests PASS on Metal 3, run with the final WGSL.
- `biome check packages/render/src/echo-stones/` (`6` files, no fixes), `@arcward/render tsc --noEmit`, `node tools/check/src/cli.ts`, `@arcward/render` Node suite `150/150` files (`954/954` tests), `turbo run typecheck lint --affected` (`40/40`), `@arcward/web build` (`896ms`): all PASS.
- New Node test: `culls fully faded instances in the vertex stage instead of discarding fragments (Apple TBDR HSR)` in `pass.test.ts`. It checks that the shader has no `discard` and no `fadeData` (comments stripped), and that both vertex entry points cull with `ECHO_CULLED_CLIP`.
