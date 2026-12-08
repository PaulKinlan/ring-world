# 2026-12-08 — Fix #579: cap `render-post` auto-exposure dark-adaptation gain at night

**Tool / model:** `[antigravity auto]` (swarm worker `render-sky`)  
**Issue:** `#579` (`bug(render/post): auto-exposure + atmo-hifi lifts 18:42 night views into bright washed-out daylight and fades out the arch on orbital/small rings`)  
**Branch:** `antigravity/fix-579-night-exposure` (off `origin/main` at `5d263ef`)

## Root cause & ablation (`960×540`, headless Chrome for Testing, Apple Metal 3)

Ablating `render-post` vs `atmo-hifi` independently at `/r/amber-hollow?t=0.78` (`18:42`)
isolated the blowout **100% to `render-post`** (`atmo-hifi` alone matched the M1 default
frame verbatim):

- `tuned-night-default`: `sky (13, 18, 36) Y = 18.3`, `arch (56, 78, 86) Y = 74.0`, `gnd (1, 3, 1) Y = 2.6`
- `tuned-night-atmo` (`?flags=render-hifi,atmo-hifi`): `sky (13, 18, 36) Y = 18.3`, `arch (56, 78, 86) Y = 74.0`, `gnd (1, 3, 1) Y = 2.6` (identical)
- `tuned-night-post` (`?flags=render-hifi,render-post`): `sky (125, 143, 186) Y = 142.0`, `arch (200, 211, 222) Y = 209.6`, `gnd (6, 61, 29) Y = 46.8`
- `tuned-night-both` (`?flags=render-hifi,atmo-hifi,render-post`): `sky (125, 143, 186) Y = 142.0`, `arch (200, 211, 222) Y = 209.6`, `gnd (6, 61, 29) Y = 46.8`

In `packages/render/src/post/exposure.ts`, `exposureRangeForRing()` coupled `maxExposure`
directly to the 64-bin histogram floor `minLog2Lum` (`-8.0` orbital/tuned, `-9.0` shadow
squares, `-10.0 + condShift` artificial light). With `DEFAULT_EXPOSURE_CONFIG.keyValue = 0.48`,
`maxExposure` reached `122.9×` (orbital/tuned), `245.8×` (squares), and up to `3,932×`
(degraded artificial light). Because `packages/render/src/sky/atmosphere.ts` emits a
scene-referred night airglow floor near `0.0061` linear luminance (`~ -7.35 EV`), auto-exposure
amplified night frames by `~79×`, pushing starry night skies straight to overcast midday
grey and clipping the lit ring arch to white.

## Changes

- **`packages/render/src/post/exposure.ts`:**
  - Exported `DEFAULT_MIN_EXPOSURE_LOG2 = -2.4` (`maxExposure = 0.48 / 2^-2.4 ≈ 2.533×`,
    leaving dusk/shaded midground `lum = 0.25` / `-2.0 EV` completely unclamped at
    `1.92×`, and capping starry night glow smoothly near velvety dark-adapted indigo).
  - Exported `MIN_ARTIFICIAL_EXPOSURE_SHIFT_LOG2 = -0.75` so degraded `artificial` rings
    (`condition < 1`) scale gently up to `+0.75` extra stops (`maxExposure ≈ 4.26×` at
    `condition = 0.125`) without branching on ring-class ids.
  - Kept the 64-bin histogram domain (`minLog2Lum`, `maxLog2Lum`) completely unchanged so
    dark luminance binning and `lumShift` scaling stay intact.
  - Because habitable-ring irradiance (`r ∝ sqrt(luminositySun)`) and sky `nightGlow` are
    normalized across star classes, clamped `minExposureLog2 = clamp(DEFAULT_MIN_EXPOSURE_LOG2 + artificialFloorShift, minLog2Lum, maxLog2Lum)` so neither red dwarfs nor white stars
    spike night exposure or invert `minExposure <= maxExposure`.
- **`packages/render/src/post/pass.ts`:** aligned `DEFAULT_RANGE.maxExposure` (used before
  `init()` / `setRing()`) with `DEFAULT_MIN_EXPOSURE_LOG2`.
- **`packages/render/src/post/exposure.test.ts`:** added unit assertions covering bounded
  night `maxExposure` across `great`, `orbital`, `tuned`, `small`, `artificial`
  (`condition = 0.125` vs `1.0`), `red` (`0.03 L☉`) and `white` (`6.0 L☉`) stars, while
  confirming `minLog2Lum <= -8` and unclamped dusk response at `lum = 0.25`.
- **`packages/render/src/post/pass.browser.test.ts`:** added a WebGPU assertion confirming
  a uniform `0.0061` linear night frame clamps `adapted` exposure to
  `pass.exposureRange.maxExposure` (`< 3.2`).

## Before / after real-GPU luminance (`960×540`, Apple Metal 3, headless Chrome for Testing)

All values are mean sRGB `0..255` (`Y = 0.2126 R + 0.7152 G + 0.0722 B`) sampled across
sky (`x < 0.4w, y < 0.45h`), upper central arch (`0.48w..0.52w, y < 0.28h`), and ground
(`y >= 0.72h`). Zero console or WebGPU errors across all `16/16` after captures.

| View | Before `sky Y` | After `sky Y` | Before `arch Y` | After `arch Y` | Before `gnd Y` | After `gnd Y` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `tuned-night-default` (`t=0.78`) | 18.3 | 18.2 | 74.0 | 74.0 | 2.6 | 2.6 |
| `tuned-night-atmo` (`t=0.78`) | 18.3 | 18.2 | 74.0 | 73.6 | 2.6 | 2.6 |
| `tuned-night-post` (`t=0.78`) | **142.0** | **28.9** | **209.6** | **88.6** | **46.8** | **8.0** |
| `tuned-night-both` (`t=0.78`) | **142.0** | **28.9** | **209.6** | **88.1** | **46.8** | **8.0** |
| `orbital-night-post` (`t=0.78`) | **150.2** | **30.9** | 124.5 | 23.5 | **47.2** | **8.0** |
| `orbital-night-both` (`t=0.78`) | **150.1** | **30.9** | 124.5 | 23.6 | **47.2** | **8.0** |
| `small-night-both` (`t=0.78`) | **139.7** | **27.2** | 130.6 | 24.5 | **49.3** | **8.2** |
| `great-eclipse-post` (`t=0.0`) | n/a¹ | **30.1** | n/a¹ | **31.8** | n/a¹ | **19.8** |
| `hifi-stack-night` (`t=0.78`) | —² | **11.9** | —² | **5.2** | —² | **9.2** |
| `great-day-both` (`t=0.50`) | 133.9 | 130.4 | 122.7 | 119.2 | 166.1 | 162.9 |
| `tuned-day-both` (`t=0.50`) | n/a¹ | 146.3 | n/a¹ | 140.1 | n/a¹ | 138.9 |

¹ Initial 1.5 s settle window fired before first frame / HUD hide on those two baseline
shots; waiting for boot completion plus 1.8 s yielded clean captures on all `16/16` after
views.  
² In the initial `1280×720` audit on `5d263ef`, `hifi-stack-great` at `18:42` rendered
like flat bright daylight; after this fix (`hifi-stack-night-after.jpg`) it renders as a
dark-adapted nocturnal forest.

Committed compact JPEGs under `docs/log/gpu/2026-12-08-fix-579/`:
- Night before/after: `tuned-night-before.jpg` / `tuned-night-after.jpg`,
  `orbital-night-before.jpg` / `orbital-night-after.jpg`,
  `small-night-before.jpg` / `small-night-after.jpg`
- Eclipse, nocturnal forest stack & midday after: `great-eclipse-after.jpg`,
  `hifi-stack-night-after.jpg`, `tuned-day-after.jpg`, `great-day-before.jpg`,
  `great-day-after.jpg`

## Verification

- `pnpm exec biome check packages/render/src/post/exposure.ts packages/render/src/post/pass.ts packages/render/src/post/exposure.test.ts packages/render/src/post/pass.browser.test.ts` — passed (`4 files`, `0` errors / `0` warnings).
- `pnpm --filter @arcward/render typecheck` — passed.
- `node tools/check/src/cli.ts` — passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/render exec vitest run src/post/exposure.test.ts src/post/pass.test.ts src/post/bloom.test.ts src/post/tonemap.test.ts` — **4/4 files, 30/30 tests PASS (`285 ms`)**.
- `pnpm --filter @arcward/render exec vitest run src/post/pass.browser.test.ts` (headless Chrome for Testing, Apple Metal 3) — **1/1 file, 4/4 tests PASS (`38 ms` / `4.61 s` total)**.
- Zero WGSL shader or GPU pass execution changes (no GPU frame-time regression).

## Left unfinished

- None for `#579` (note: cool ambient grazing tint on nocturnal ground-cover grass blades
  is tracked separately under `#535` / `PR #561`).
