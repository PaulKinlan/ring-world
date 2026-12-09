# Session Log: CraftPass & SystemSpacePass Apple Metal 3 WGSL Optimization

- **Tool / Model:** Antigravity `gemini-flash-next` (`render-taa` swarm worker)
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-render-craft-and-system-space` (base `origin/main` `dad45018`)
- **Refs:** `#266, #331, #736, #1104, #1394`

## What Was Done

1. **Apple Metal 3 Hardware Baseline Profiling (`apple metal-3`, `GPUQuerySet` `n=22`, `--headless`):**
   - Profiled both `CraftPass` (`suit-boost`, `flycycle-water`, `ship-mach`, `ship-vacuum`) and `SystemSpacePass` (`ring-view`, `tangent-arc`) across `1080p` (laptop) and `1440p` (hero) in both standalone and coalesced `SharedColorPass` modes, plus saved `480x270` `rgba16float` parity ground-truth textures.
   - Discovered `SystemSpacePass` (`system-space.wgsl`) took **`2.08–3.70 ms` @ `1080p`** and **`4.79–4.82 ms` @ `1440p`** standalone (**`1.41–4.28 ms` coalesced**), driven by duplicate `shadeRingHit` / `shadeShadowPlateHit` unrolled inlines (high VGPR pressure / low Metal occupancy), unculled starfield/corona evaluations behind opaque hits, 8 unconditional per-pixel float divisions in `rayPointGlow`, and per-pixel recomputation of linear camera rays and frame constants.
   - Discovered `CraftPass` (`ship-mach` `1440p`) hit `p95 = 0.6602 ms` (`0.308 / p95 = 0.457 ms` in `render-craft.ts` standalone hero), driven by per-fragment `viewSpaceSunDir()` (`4x length + 4x div`), per-fragment `cos(roll)`/`sin(roll)` trig, `tanh()` roll shift even at zero bank or in `suit`, double hull-normal normalization, and unskipped bottom-nose SDF / energy-bar evaluation on the top/side canopy strips.

2. **`packages/render/src/system-space/{system-space.wgsl,pass.ts,system-space.test.ts}` (`9.4x–17.4x` Metal 3 speedup):**
   - Expanded uniform buffer bind-group stage visibility in `pass.ts` to `GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT` (and updated `GPUShaderStage` stub in `system-space.test.ts`).
   - Hoisted linear perspective ray direction (`rayVec`), `roConsts`, `ringMisc`, `starColHash`, and `shadeMeta` into `@vertex fn vs` (`3` vertices total).
   - Replaced 4 duplicate cylinder shading blocks (`tM1, tS1, tS0, tM0`) with a **single unified front-to-back compositing loop** (`tHits = array<f32, 4>(tM0, tS0, tS1, tM1)` — exact geometric near-to-far order for concentric cylinders `rSh < 1.0`), early-exiting once `trans <= 1e-4` and skipping `starfieldColor` + corona behind opaque ring/plate hits; tightened quadratic `z`-slab culling to exact feather thickness and removed redundant `safeNormalize2(p.xy, ...)` on unit cylinder hits.
   - Reordered `rayPointGlow()` to reject `dot(diff, diff) * sharp >= proj * proj` before dividing, eliminating ~`29.5M` float divisions per 1440p frame across empty sky pixels.

3. **`packages/render/src/craft/{craft.wgsl,craft.test.ts}` (`-21%..-56%` p50, `-73%..-79%` p95):**
   - Hoisted `viewSpaceSunDir()`, `sunH`, `backRimWrap`, `invH`, `aa`, `sunVis`, `sunKey`, `skyFill`, `pulseGlow`, `groundBounce`, `cos(roll)`, `sin(roll)`, and `sunlitWash` into `vsFrame` (`6–24` vertices).
   - Added early `tierId == 1` (`suit`) fast return skipping roll trig/`tanh`/light setup, gated `ship` `smoothEdge` behind `machGlow > 0.002 || pulseGlow > 0.002 || orbitalWake > 0.002`, gated `noseMask`/`exp(-ax*ax*65)`/`panelGroove`/`evalEnergyBar`/`attPip` away from top/side canopy strips, removed duplicate `safeNormalizeCraft` before `shadeCraftMetal()`, and rejected `v2 >= 1.0` before `smoothstep` calls in `fsTrail`.
   - Zero edits to `packages/render/src/craft/pass.browser.test.ts`, `packages/render/src/craft/workbench.ts`, `packages/core`, `public.ts`, `index.ts`, or `pnpm-lock.yaml`.

## Real Apple Metal 3 Measurements (`apple metal-3`)

| Pass / Scenario | Tier | Baseline p50 / p95 | Optimized p50 / p95 | Coalesced Delta (Before -> After) | Speedup |
| --- | --- | --- | --- | --- | --- |
| `craft:suit-boost` | `1080p` | `0.0641 / 0.0684 ms` | `0.0282 / 0.0365 ms` | `+0.0000 -> +0.0000 ms` | `2.27x` (`-56.0%`) |
| `craft:ship-mach` | `1080p` | `0.1487 / 0.5555 ms` | `0.1176 / 0.1197 ms` | `+0.0522 -> +0.0000 ms` | `-20.9%` p50 / **`-78.5%` p95** |
| `craft:ship-mach` | `1440p` | `0.1833 / 0.6602 ms` | `0.1735 / 0.1768 ms` | `+0.0984 -> +0.0788 ms` | `-19.9%` coal / **`-73.2%` p95** |
| `craft:ship-vacuum` | `1440p` | `0.1434 / 0.1443 ms` | `0.1635 / 0.1664 ms` | `+0.0804 -> +0.0666 ms` | `-17.2%` coalesced delta |
| `sys:ring-view` | `1080p` | `2.0765 / 2.1109 ms` | `0.2209 / 0.2216 ms` | `1.4104 -> 0.2171 ms` total | **`9.40x`** (`6.50x` coal) |
| `sys:tangent-arc` | `1080p` | `3.6961 / 4.0355 ms` | `0.2121 / 0.2129 ms` | `1.6124 -> 0.2065 ms` total | **`17.43x`** (`7.81x` coal) |
| `sys:ring-view` | `1440p` | `4.8161 / 5.3462 ms` | `0.4470 / 0.6766 ms` | `+2.4423 -> +0.2902 ms` delta | **`10.77x`** (`8.42x` coal delta) |
| `sys:tangent-arc` | `1440p` | `4.7923 / 5.9439 ms` | `0.3705 / 0.6331 ms` | `+4.2320 -> +0.2647 ms` delta | **`12.93x`** (**`15.99x`** coal delta) |

- **`rgba16float` parity (`480x270`, vs pre-edit Metal 3 baseline):**
  - `craft:suit-boost`: `bitDiffs=0`, `maxAbsDiff=0.000000` (`0.0000%` differ)
  - `craft:flycycle-water`, `flycycle-land`, `ship-mach`, `ship-vacuum`: `maxAbsDiff=0.000488`, **`0.0000%`** differ `> 0.001`
  - `sys:tangent-arc`: `maxAbsDiff=0.000977`, **`0.0000%`** differ `> 0.001`
  - `sys:ring-view`: **`0.0008%`** (`1` boundary pixel out of `129,600` at `bandMask=0.005` threshold, `maxAbsDiff=0.011719`)

## Verification

- `probe-craft-sys-metal3.ts --compare` (Apple Metal 3 `--headless`, `validation=null`): PASS
- `node --experimental-strip-types tools/bench/gpu-checks/render-craft.ts --headless --no-shots`: Flash-check `0.25 Hz <= 3.0 Hz` PASS, `0` console/page errors
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/craft/pass.browser.test.ts src/system-space/pass.browser.test.ts`: `2/2 (5/5)` PASS (`1.60s`, `gpu.system-space` `0.2233 ms` @ `1080p`, `0.3860 ms` @ `1440p`)
- Post-final-code-edit off-GPU checks: `biome check` (`3` files, `0` warnings), `@arcward/render tsc --noEmit`, `node tools/check/src/cli.ts`, `@arcward/render` Node Vitest **`128/128 (849/849)`**, `pnpm turbo run typecheck lint --affected` **`14/14`**, `@arcward/web build` (`673ms`): all PASS.
