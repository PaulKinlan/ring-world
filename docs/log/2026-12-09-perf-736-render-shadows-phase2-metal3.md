# 2026-12-09 — `ShadowsPass` Phase 2 on Apple Metal 3: `ContactShadowPass` convex ray fast path & `shadowAt` 4x gather PCF (`Refs #736, #2280`)

Tool / model: `[antigravity hydrogen-l-tf-high]`
Branch: `antigravity/perf-736-render-shadows-phase2-metal3`

## Scope

Modified only inside `packages/render/src/shadows/` (+ this log):
- `packages/render/src/shadows/contact.wgsl`
- `packages/render/src/shadows/shadow-sample.wgsl`
- `packages/render/src/shadows/producers.test.ts`
- `docs/log/2026-12-09-perf-736-render-shadows-phase2-metal3.md`

No edits to `layout.ts` (`ShadowUniforms` remains `448 B`), `shadow-at.ts`, `*.browser.test.ts`, `index.ts`, `public.ts`, `packages/core`, `.github/workflows/**`, or `pnpm-lock.yaml`. Zero raw `performance.now()` calls in `*.test.ts`.

## What changed

1. **`packages/render/src/shadows/contact.wgsl` (`ContactShadowPass` `csContact` / `traceContactShadow`):**
   - **Convex screen-space ray fast path (`bothInBounds`):** Evaluates `s1 = s0 + sd` and tests `s0.w > 1e-5 && s1.w > 1e-5 && all(s0.xy > 0) && all(s0.xy < s0.w) && all(s1.xy > 0) && all(s1.xy < s1.w)` once before the 12-step march. Because homogeneous clip interpolation `s(t) = (1 - t) * s0 + t * s1` (`t in [0.02, 1]`) is convex, every step along `bothInBounds` rays (95%+ of near-field pixels since `marchLen <= 1.8 m`) is guaranteed to stay inside `(0, 1)^2` with positive `w`. The fast loop eliminates per-step `clip.w <= 1e-5` and `suv` bounds branches, drops the redundant lower clamp on `min(vec2<i32>(floor(suv * fDims)), maxCoord)`, replaces per-step `clamp(..., 0.02, 1.0)` with `select(tRaw, max(tRaw, 0.02), i == 0)`, and hoists `hasNr` / `fNrDims` / `maxNrCoord`. Edge/clip rays keep the exact fallback loop (`0` byte differences).
   - **Early back-facing reject before `inverseSqrt` (`octUnnormContact`):** Decodes octahedral normals without normalizing first, returning `1.0` when `len2 > 1e-8 && dot(rawN, frame.sunDir.xyz) <= 0.0` before computing `inverseSqrt(max(len2, 1e-8))`.

2. **`packages/render/src/shadows/shadow-sample.wgsl` (`shadowAt`):**
   - **4x `textureGatherCompare` separable `[1-f, 1, 1, f]` 3x3 PCF (`shadowCascadeSample`):** Replaces the nested `3x3` loop of `9` filtered `textureSampleCompareLevel` calls with `4` loop-free `textureGatherCompare` calls over the exact `4x4` texel support (`st = uv * texels - 0.5; base = floor(st); f = st - base; uv0 = base * texel;`).
   - **Constant-index `shadowCascadeOne` dispatch (`shadowCascadesAt`):** Replaces dynamic uniform/layer indexing `shadowCascadeOne(worldPos, normal, i)` and `i + 1` with explicit constant-index `if/else if` calls (`0..3`), matching `shadowHfStep`.
   - **Heightfield UV scale-bias fold (`shadowHfSampleLevel`):** Folds `(d * 0.5 * texels + 0.5 * texels + 0.5) / texels` to `d * 0.5 + (0.5 + 0.5 / texels)`.

3. **`packages/render/src/shadows/producers.test.ts`:**
   - Added contract & algebraic equivalence tests pinning `bothInBounds` / `octUnnormContact` in `contact.wgsl` (`2,000` random convex rays) and loop-free `4x textureGatherCompare` + constant-cascade dispatch in `shadow-sample.wgsl` (`maxErr < 1e-12` vs `3x3` bilinear box filter).

## Apple Metal 3 Measurements & Parity

Measured on `apple metal-3` (`--enable-unsafe-webgpu`, `--enable-dawn-features=disable_timestamp_query_quantization`, `--disable-gpu-vsync`, `--disable-frame-rate-limit`) under serialized `[gpu-lock]` using `ShadowsPass` (`8` resident heightfield levels from `FunctionTerrainSource`, `600`-triangle tree cascade caster across cascades `0..2`, `timeS = 18500`) and `ContactShadowPass` (`depth32float` terrain + grass stripes, `rgba8unorm` octahedral `normalRoughness`), one pass per command buffer submit, `8` warmup + `16` ABBA quartets (`origin/main` vs branch, forward & reversed) + full-frame parity readback:

| Workload & Resolution | Self-check (`med` / `min`) | `origin/main` -> branch (`med`) | `origin/main` -> branch (`min`) | Reversed (`med` / `min`) | Pixel parity |
| --- | ---: | ---: | ---: | ---: | --- |
| **`ContactShadowPass` `2560x1440`** | `-0.40% / -0.37%` | `0.4017 -> 0.3597 ms` (**`-10.46%`**) | `0.3957 -> 0.3535 ms` (**`-10.68%`**) | `+11.24% / +11.59%` | **`0 / 3,686,400` `diffPx`** (`maxDiff = 0`) |
| **`ContactShadowPass` `1920x1080`** | `-2.40% / +0.54%` | `0.3547 -> 0.3437 ms` (`-3.08%`) | `0.2779 -> 0.2266 ms` (**`-18.45%`**) | `+1.99% / +10.96%` | **`0 / 2,073,600` `diffPx`** (`maxDiff = 0`) |
| **`shadowAt` `2560x1440`** | `-0.13% / 0.00%` | `0.3211 -> 0.2694 ms` (**`-16.10%`**) | `0.3191 -> 0.2687 ms` (**`-15.80%`**) | `+19.21% / +18.69%` | `2 / 3,686,400` `> 1e-3`, `maxAbs = 0.001465` (`< 0.38` 8-bit LSB) |
| **`shadowAt` `1920x1080`** | `-7.34% / +1.03%` | `0.1890 -> 0.1574 ms` (**`-16.72%`**) | `0.1863 -> 0.1565 ms` (**`-16.01%`**) | `+19.32% / +18.52%` | `1 / 2,073,600` `> 1e-3`, `maxAbs = 0.001221` (`< 0.32` 8-bit LSB) |

*(Baseline `HeightfieldPart` `hfMarch` step on `1440p` was measured separately at `0.0097 ms` median.)*

### Tried and dropped

- Workgroup shapes `(16, 8)` and `(32, 4)` in `contact.wgsl`: `(16, 8)` was flat (`-0.54%` min, `+6.36%` med on 6x batch) and `(32, 4)` regressed (`+9.98%` min).
- `octUnnormH` `f16` variant in `contact.wgsl`: `+0.71%` min regression and `159` `diffPx` (`maxDiff = 255` at quantization ties).
- `invClip.w` `clipStart` reuse in `contact.wgsl`: `-0.18%` min (noise) and `21` `diffPx` (`maxDiff = 255`).
- `shadowCascadesAt`-before-`shadowHeightfieldAt` ordering in `shadowAt`: slightly slower on low sun (`+3.19%` med) where terrain heightfield shadows cull cascades early.
- Unrolled `3x3` `textureSampleCompareLevel` (`const_casc_unroll`): `+2.88%` vs baseline, superseded cleanly by `4x textureGatherCompare`.

## Verification

- `pnpm exec biome check packages/render/src/shadows docs/log/2026-12-09-perf-736-render-shadows-phase2-metal3.md`: PASS
- `pnpm --filter @arcward/render exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/render exec vitest run --project node src/shadows/`: **8/8 files, 74/74 tests PASS** (`2.90 s`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadows/ src/terrain/pass.browser.test.ts src/groundcover/pass.browser.test.ts src/trees/pass.browser.test.ts src/frame/hifi.browser.test.ts` (Apple Metal 3): **9/9 files, 62/62 tests PASS** (`8.11 s`; `terrain golden: 0 of 9216 pixels differ`, `hf shadow: 248/248 within 0.1`, shadow edge `117 === 117`)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
