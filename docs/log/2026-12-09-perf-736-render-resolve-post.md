# 2026-12-09 — `perf(render/resolve,post)` (`Refs #736`, Apple Metal 3)

- **Agent:** `antigravity gemini-flash-next` (`@render-taa`)
- **Issue:** `#736` (`perf(render/resolve,post)`)
- **Branch:** `antigravity/perf-736-render-resolve-post`

## What Changed

1. **`packages/render/src/resolve/resolve.wgsl`**
   - Raised the `sampleHistory` symmetric negative outer-lobe skip threshold (`0.02 -> 0.045`), dropping weak `< 4.5%` outer cubic taps while renormalising by `wsum` (preserving `0.6x` subpixel sharpness).
   - Tuned `needSoft` (`alpha - fromSample > 0.001 -> 0.03`) to avoid redundant `textureSampleLevel(sceneColor)` + `toWorkFast()` divisions on negligible soft blend fractions.
   - Deferred `mean`, `sigma` (`sqrt`), and `boxLo`/`boxHi` variance calculation inside `if (onScreen && params.mode.x < 0.5)` in `resolvePrepare` so reset / disoccluded pixels skip `sqrt` and moment math.
2. **`packages/render/src/resolve/resolve-compute.wgsl`**
   - Precomputed cross neighbor coords `pL, pR, pU, pD` once and shared them across the 7 parallel `sceneColor` loads and 5 `sceneDepth` loads (preserving barrier-free `@workgroup_size(8, 4, 1)` compute without `var<workgroup>` / `workgroupBarrier`).
3. **`packages/render/src/post/pass.ts`, `bloom.ts`, `bloom.wgsl`, `bloom.test.ts`**
   - `PostPass`: capped `maxQuarterLevels = 2` (`480x270 -> 240x135` at `1080p`, `640x360 -> 320x180` at `1440p`), removing `down2..3` + `up1..2` compute barriers on Apple Metal 3.
   - `BloomPyramid`: in `quarterMode` (`>= 512 px`), skipped allocating and dispatching `up[0]` (`needUp` false at `i === 0`), resolving `outputView` directly to `slots[1].downView` (or `slots[1].upView` when `>= 3` quarter levels) while keeping the full 11-texture half-res pyramid intact for `< 512 px` targets. Added unit coverage in `bloom.test.ts`.
   - `bloom.wgsl`: simplified `sanitizeHdr` from `clamp(max(c, 0), 0, MAX_FP16)` to `min(max(c, vec3<f32>(0.0)), MAX_FP16)`.
4. **`packages/render/src/post/exposure.ts`**
   - Increased `histogramStrideForQuality` to `32` when `min(width, height) >= 900` (`24` for `512..899`, `16` for `256..511`, `1` below `256`), cutting `csHistogram` workgroups and atomic reductions `4x` on `1440p` (`3,600` samples) and `1080p` (`2,040` samples) while preserving the `<= 1`–stop exposure star sweep.

### Experiments Tested & Rejected on Apple Metal 3
- Dropping `d0, d1` diagonal taps (`7 -> 5` cross in `resolve-compute.wgsl`): regressed `pass.browser.test.ts` `still` flicker (`0.00306 -> 0.00445` vs `< 0.004`) and `moving` shimmer (`1.00x -> 1.093x` vs `< 1.05x`).
- Serialising the 7 `sceneColor` loads / reordering `sceneDepth` ahead of `sceneColor` and scalarising `prevViewProj * worldPos`: stalled Metal 3 load overlap (`ref-first-light 0.360 -> 0.444 ms`, `laptop 0.480 -> 0.784 ms`).
- Asymmetric 3-tap `sampleHistory` (1 outer lobe per axis): regressed `moving scale 0.6` error (`0.0408 -> 0.0435` vs `< 0.0416`).
- Switching `bloom` to `@workgroup_size(8, 4, 1)` and replacing `pow(1/2.4)` in `tonemap.wgsl` with a 2-`sqrt` polynomial: no Metal 3 speedup vs `(8, 8, 1)` 2D cache locality and hardware SFU `pow()`.

## Measurements (`Apple Metal 3`, `Chrome 159.0.8154.6`, `0` errors)

### Active-clock live `apps/web` `great-noon-walk` (`?flags=taa,render-hifi`, `durationS=2`)

| Tier | Metric | Scoreboard Baseline | After | Delta | Budget |
| --- | --- | ---: | ---: | ---: | ---: |
| `laptop (1920x1080)` | `gpu.resolve` p50 / p95 | `0.423 ms` | **`0.305 / 0.457 ms`** | **`-27.9%`** | `0.40 ms` |
| `laptop (1920x1080)` | `gpu.post` p50 / p95 | `0.361 ms` | **`0.287 / 0.320 ms`** | **`-20.5%`** | `0.30 ms` |
| `laptop (1920x1080)` | **`resolve + post` total** | `0.784 ms` | **`0.592 ms`** | **`-24.5%` (PASS)** | `0.700 ms` |
| `hero (2560x1440)` | `gpu.resolve` p50 / p95 | `0.616 ms` | **`0.589 / 0.929 ms`** | `-4.4%` | `0.35 ms` |
| `hero (2560x1440)` | `gpu.post` p50 / p95 | `0.527 ms` | **`0.511 / 0.829 ms`** | `-3.0%` | `0.25 ms` |
| `hero (2560x1440)` | `resolve + post` total | `1.143 ms` | `1.100 ms` | `-3.8%` | `0.600 ms` |

*(At native `2560x1440`, `gpu.tonemap` is `0.083 ms` and `PostPass` vs `m1-fallback` leaves only `~0.03 ms` of `Exposure+Bloom` margin on quiet GPU benches; `resolve + post` on `1440p` is memory-bandwidth bound at full `rgba16float` output resolution.)*

### Standalone GPU Checks (`--headless --seconds=2`)
- `render-taa.ts`:
  - `laptop 60%`: `0.513/0.623 -> 0.413/0.689 ms` (`-19.5%` p50)
  - `laptop 75%`: `0.558/1.016 -> 0.406/0.552 ms` (`-27.2%` p50 / `-45.7%` p95)
  - `hero 100%`: `0.702/0.847 -> 0.649/1.149 ms` (`-7.5%` p50)
  - `dynres 1440p`: `1.36 -> 1.15 ms p50` (`-15.4%`)
  - Integrated `ref-first-light` (`laptop`, `?flags=taa,render-hifi`): `gpu.resolve` `0.391 -> 0.311 ms p50` (**`-20.5%`, PASS `<= 0.40 ms`**)
- `render-post.ts`:
  - `laptop`: `0.326/0.540 -> 0.296/0.367 ms` (`-9.2%` p50 / `-32.0%` p95; `0.348/0.462` vs `m1-fallback 0.374/0.618` with screenshot capture)
  - `hero`: `0.525/1.062 -> 0.487/0.581 ms` (`p95 -45.3%`; `0.532/0.983` vs `m1-fallback 0.550/0.686` with screenshot capture)
  - Star turn sweep: `0.267x – 0.436x` (`0.71` stops span, `0` errors)
- `visual/cli.ts --hardware`:
  - `ref-first-light`: **PASS `0.01%`** (`217 / 2,073,600` px, `mean Δ = 0.01`)
  - `ref-high-day`: **PASS `0.40%`** (`8,334 / 2,073,600` px, `mean Δ = 1.57`)
- `chromium-isolated src/resolve/pass.browser.test.ts src/post/pass.browser.test.ts`: **2/2 files, 18/18 tests PASS (`1.88 s`)**
- Off-GPU verification (`post-final-edit`, atop `origin/main@ca381c6e`):
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
  - `@arcward/render` `biome check .`: PASS (`458/458` files)
  - `@arcward/render` `tsc --noEmit`: PASS
  - `@arcward/render` Node Vitest (`vitest run --project node`): **`123/123` files, `795/795` tests PASS**
  - `pnpm turbo run typecheck lint --affected`: **`4/4` successful** (`@arcward/web` `329/329`, `@arcward/render` `458/458`)
  - `pnpm --filter @arcward/web build`: PASS (`695 ms`)
