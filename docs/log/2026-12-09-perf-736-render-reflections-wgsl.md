# 2026-12-09 — `ReflectionsPass` Metal 3 audit and `csResolveQuarter` optimisation (`Refs #736`)

Tool / model: `[antigravity opus-5.5-high]` (`render-post`; started on `gemini-flash-next`, switched for quota).

## What I did

I profiled the default-on `ReflectionsPass` on real Apple M4 Pro (Metal 3, headless Chromium
`--enable-unsafe-webgpu --enable-webgpu-developer-features`, serialized `[gpu-lock]`) and shipped one
change: the quarter-trace temporal resolve kernel `csResolveQuarter` (`SSR_RESOLVE_WGSL` in
`packages/render/src/reflections/ssr.ts`).

- **Before:** each 8x8 workgroup staged a 10x10 halo of `curTex` into `var<workgroup> wgCur`,
  hit a `workgroupBarrier()`, then every thread resolved its 2x2 output block in a generic loop.
- **After:**
  - Each thread reads its centre and the 4 cross neighbours straight from `curTex`. The clamping is
    the same as the old staging tile (`min(cq, curMax)`, neighbours clamped to `[0, curMax]`).
  - Blocks wholly outside the target return before any texture read.
  - Blocks with no traced texel (and no traced neighbour to fill from) store their four zeros early.
  - Fully interior temporal blocks resolve all four texels in one unrolled step. Each texel still
    computes its own `uv`/`prevUv` from its integer coordinate, does its own water test and falls
    back to `cur` when its `prevUv` leaves `[0,1]`, so the output matches the loop.
  - Edge blocks keep the original loop unchanged.
- New Node tests in `ssr.test.ts` pin the no-workgroup-memory contract, the neighbour clamps, the
  early return and the per-texel uv arithmetic.

No other files changed. Exclusions respected: no edits to `pass.browser.test.ts`, `index.ts`,
`packages/core` or `pnpm-lock.yaml`.

## Measurements (Apple M4 Pro, Metal 3)

Harnesses (scratch, not committed): `probe-reflections-metal3.mjs` (baseline, per-pass timestamps,
`rgba16float` capture of `reflectionTexture` plus the wet-composited scene) and
`ablate-reflections-metal3.mjs`. The ablation harness builds every variant as its own
`ReflectionsPass` on one device, runs a warm-up pass, then a forward/reverse/forward/reverse ABBA
schedule of 16 timestamped frames per slot. All frames are queued without `mapAsync` stalls and
resolved once at the end. Parity is a deterministic 4-frame capture after `resetHistory()`. Textures wider than 1400 px are
sampled at every 2nd pixel in x and y; narrower ones (the laptop 0.5x targets) use every pixel.

**Baseline per-kernel X-ray (`origin/main`, p50 ms):**
- `lake_high_1440p` (hero, checker trace): `waterChecker 0.219`, `resolveQuarter 0.169`, `classify 0.065`.
- `wet_high_1440p`: `wetOpaque 0.146`, `waterChecker 0.082`, `wetComposite 0.072`, `resolveQuarter 0.060`, `classify 0.053`.
- `lake_notemp_1440p` (full-res + Hi-Z, no temporal): `water 1.320`, `hiz.init 0.047`.
- `lake_low_1080p`: `waterQuarter 0.052`, `classify 0.027`, `resolveQuarter 0.026`.
- `probe_dirty_1440p`: `probe.bake 0.008`, `probe.filter 0.020`. The probe is not a hotspot.

**Final paired `origin/main` (BASE) vs branch, total `ReflectionsPass` GPU time, p50:**

| Scene | BASE ms | Branch ms | Δ | Parity |
| --- | --- | --- | --- | --- |
| `lake_low_1080p` | 0.1008 | 0.0906 | -10.1% | `bitDiffs=0` |
| `lake_high_1080p` | 0.1918 | 0.1786 | -6.9% | `bitDiffs=0` |
| `lake_low_1440p` | 0.2120 | 0.1649 | -22.2% (p25 0.1831 → 0.1634, -10.8%) | `bitDiffs=0` |
| `lake_high_1440p` | 0.3620 | 0.3440 | -5.0% | `bitDiffs=0` |
| `wet_high_1440p` | 0.3994 | 0.3995 | +0.0% | refl and wet scene `bitDiffs=0` |
| `lake_notemp_1440p` | 1.4355 | 1.4193 | -1.1% (path does not use this kernel) | `bitDiffs=0` |

An earlier ABBA run of the same change (named `R2`, BASE = files on disk) measured `lake_low_1440p
-10.2%`, `lake_high_1440p -14.2%` and `wet_high_1440p -3.2%`. Run-to-run spread on the 1440p hero
cases is several percent, so I'd call the gain about `-5..-14%` on `lake_high_1440p` and about
`-10%` on `lake_low`. `wet_high_1440p` is within noise.

**Verify against the saved `origin/main` baselines** (`probe-reflections-metal3.mjs --mode=verify`):
`bitDiffs=0`, `gt1e3=0` in all 7 scenes, including the `wet_high_1440p` composited scene.

## Measured and dropped

All of these were measured with the same ABBA harness on Metal 3 and rejected:
- **`R1`:** the same resolve with a 2x2 unroll but keeping the workgroup halo. `lake_high_1440p -0.9%` vs `-6.4%` for `R2` in the same run, and more complex.
- **`T1a`:** a pipeline-overridable `SSR_HIZ_TRACE` constant that compiles the dead Hi-Z branch out
  of the temporal quarter/checker pipelines, plus a march epilogue hoisted out of the loop and a
  skipped redundant candidate load. Within noise or slower (`+5.8%` / `-2.7%` / `+4.5%`), and the
  hoist moved 1 px on Metal (`2.4e-4`), so it's not exact.
- **`T1b`:** reusing the clip-space origin from the `waterDepth` unprojection instead of a second
  `viewProj` multiply. `-10.1%` on `lake_high_1440p` in one run but `+3.4%` on `notemp`; not exact
  (`<= 0.0012%` px > 1e-3).
- **`T1c`:** marching in scene-pixel units. `-9.0%` on `lake_high_1440p` in one run, within noise
  elsewhere; not exact (up to `0.0025%` px > 1e-3, max 0.55).
- **Wet-opaque reciprocal uv:** `(x + 0.5) * (1/W)` instead of `/ W` flips `floor()` at 2x
  upsampling, which changed 1.4% of wet pixels (max 0.40) on SwiftShader. Never shipped.

## Verification (final bytes)

- Metal 3 `chromium-isolated src/reflections/pass.browser.test.ts`: `4/4` PASS.
- `@arcward/render` Node (`vitest --project node`): `150/150` files, `956/956` tests.
- `pnpm exec biome check` on the changed files: clean.
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm turbo run typecheck lint --affected`: `40/40`.
- `pnpm --filter @arcward/web build`: PASS.

## Left for later

- `waterChecker`/`waterQuarter` (the SSR march) is now the largest temporal cost. None of the
  trace-level rewrites I tried beat noise exactly. A bigger win probably needs fewer march steps or a
  cheaper depth source (for example a half-res depth copy for the quarter trace), which changes visuals.
- The full-res, no-temporal `water` path (`1.32 ms` at 1440p) only runs when temporal resolve is off.
