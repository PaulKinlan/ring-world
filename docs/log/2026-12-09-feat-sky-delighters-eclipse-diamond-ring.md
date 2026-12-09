# 2026-12-09 — Shadow-Square Eclipse Penumbra & Burnt-Orange Diamond-Ring Diffraction Spectacle (`packages/render/src/sky-delighters/`)

**Tool / Model:** Antigravity (`gemini-4-neon`)  
**Branch:** `antigravity/feat-sky-delighters-eclipse-diamond-ring`

## What Changed

Enhanced `?flags=sky-delighters` (`packages/render/src/sky-delighters/`) with a phase-coupled **Shadow-Square Eclipse Penumbra & Burnt-Orange Diamond-Ring Diffraction Spectacle** with zero uniform buffer expansion (`UNIFORM_BYTES = 752` unchanged) and zero golden regression on non-eclipse views:

1. **Live Eclipse Phase & Ingress/Egress Limb Coupling (`schedule.ts`, `pass.ts`):**
   - Added `eclipseEdgeSignFromDayFraction(dayFrac)` returning `+1` (`+s`, spinward limb) during dusk ingress (`dayFrac >= 0.5`, shadow square advancing from `-s`) and `-1` (`-s`, antispinward limb) during dawn egress (`dayFrac < 0.5`, shadow square retreating toward `+s`).
   - Added smooth, WCAG 2.2 SC 2.3.1-calm `diamondFlare` envelope (`smoothstep(0.006, 0.075, vis) * (1 - smoothstep(0.16, 0.52, vis))`) peaking at grazing plate-edge contact and vanishing strictly to `0` in deep totality (`<= 0.005`), wider partial openings (`>= 0.52`), full daylight (`>= 0.96`), and non-`squares` rings.
   - Wired `dayFractionAt(ring, camAbsS, timeS)` and optional `SkyDelightersDebugOverride.eclipseEdgeSign` in `SkyDelightersPass.encode()`, packing `diamondFlare` into the existing unused `q.c.w` float slot (`d[qOff + 15]`).
2. **Sweeping Coronal Penumbra Rim & Burnt-Orange Diffraction Flare (`delighters.wgsl`):**
   - Added directional `penumbraRim` hugging the grazing hemisphere (`+diamondDir`) in warm copper-orange while preserving full 360° `limbBand` continuity around the occluded star.
   - Added `burntBloom` and shadow-square-silhouetted Fresnel knife-edge `diffraction` spikes (perpendicular to the straight plate edge plus `±60°` optical rays) in burnt-orange around the incandescent diamond bead, using pure algebraic `exp()` early-outs (zero `pow()`, zero extra textures, zero non-uniform derivatives).
3. **Tests (`schedule.test.ts`, `pass.test.ts`, `pass.browser.test.ts`):**
   - Verified ingress/egress limb reversal, `diamondFlare` phase bounds, 200-step WCAG smoothness (`maxStrengthStep < 0.1`, `maxFlareStep < 0.12`), live `dayFractionAt` uniform packing, non-eclipse 0-draw fast-path, and real WebGPU burnt-orange RGB signature (`R > G > B`, `R > 1.6 * B`), limb mirroring, and smooth off-contact decay.

## Verification & Measurements

- `node tools/check/src/cli.ts`: **PASS** (`14/14` checks incl. `wgsl`, `exports`, `content-manifest`)
- `biome check packages/render/src/sky-delighters/`: **PASS** (`7` files, `0` issues)
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS** (`0` errors)
- `@arcward/render` Node Vitest `src/sky-delighters/`: **3/3 files, 20/20 tests PASS** (`290 ms`)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`chromium-isolated`) `src/sky-delighters/pass.browser.test.ts`: **1/1 file, 4/4 tests PASS** (`382 ms`, `warm frame CPU = 0.103 ms`, `0` WebGPU validation errors).
