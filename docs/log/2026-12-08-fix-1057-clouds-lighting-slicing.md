# 2026-12-08 — Fix `#1057`: Luminous sunlit cloud top multiple scattering & grazing pancake-slicing fix (`packages/render/src/clouds/**`)

Tool / model: `antigravity gemini-4-neon` (`@water-border` swarm worker).

## What I did

Audited `packages/render/src/clouds/**` live on real Chrome Apple Metal 3 (`kulnon-berosrus`, `Small`, Walk `520 m` `10:26`, low sun, and `5 km` above-cloud flight) under full M1.5 flags (`render-clouds,atmo-hifi,render-hifi,...`) and fixed two major cloud visual realism defects (`Closes #1057`):

1. **Fixed dark bruised purple-grey cloud tops (`packages/render/src/clouds/pass.ts`):**
   - Previously, `powderTerm` (`0.45–0.65×`) multiplied all three HG scattering octaves (`ph0 + ph1 + ph2`), and at side/back-scattering (`mu < 0`, looking down onto sunlit cumulus tops from `4.5–5 km` or viewing cumulus away from the star) `ms` dropped to `0.04–0.09`, leaving direct solar radiance dimmer than zenith-heavy `hifiSkyLight.up` (`mix(up, side, 0.40) * 1.35`).
   - Now `powderTerm` applies strictly to 1st-order direct scattering (`ph0 * exp2(sOdL2) * powderTerm`), a physically-motivated isotropic deep multiple-scattering term (`isoMs = (0.145 * (0.35 + 0.65 * hf)) * exp2(sOdL2 * 0.065)`) preserves luminous white water-droplet diffuse scattering from every viewing angle (including above cloud tops at `5 km`), and `skyTop` balances toward horizon sky (`mix(hifiSkyLight.up, hifiSkyLight.side, 0.62) * 1.15`) so shadowed undersides stay clean atmospheric blue-grey instead of dark plum.
2. **Eliminated horizontal pancake slicing on mid-distance grazing clouds (`packages/render/src/clouds/pass.ts`):**
   - Tightened `baseStepM` from `max(250.0, t0 * 0.068)` (which inflated `dt` to `1,000–1,700 m` at `15–25 km` and clamped `effectiveSteps` to `20`) to `max(160.0, t0 * 0.024)` so grazing mid-distance cumulus march at `360–600 m` (`44–64` steps) with empty-space skipping (`CLOUD_MAX_EMPTY_STRIDE = 4`) intact.
3. **Regression test (`packages/render/src/clouds/pass.browser.test.ts`):**
   - Added high-altitude above-cloud (`h = 4,500 m`, `pitch = -0.45 rad`) WebGPU test under live `AtmosphereHifiPass` verifying bright, neutral-warm sunlit cloud tops (`r > 0.60`, `r / b > 0.75`).

## Checks & Apple Metal 3 measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render lint`: **PASS** (`349` files, `0` issues)
- `pnpm --filter @arcward/render exec vitest run --project node src/clouds/`: **3/3** files, **28/28** tests **PASS**
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/clouds/pass.browser.test.ts`: **3/3** WebGPU tests **PASS** (`shadowRelErr = 0.17%`, `encodeMedianMs = 0.010 ms`)
- `node tools/bench/src/cli.ts --visual --hardware` (`1920×1080`, Apple Metal 3): **4/4 PASS** pixel-identical
- Real Chrome Apple Metal 3 live `gpu.clouds` (`kulnon-berosrus`, full 15-flag M1.5, `high` tier):
  - Walk horizon view (`1280×720`): **`gpu.clouds = 0.42 ms`** (`✓ OK`)
  - High-altitude `5 km` above clouds (`1440×900`): **`gpu.clouds = 0.48 ms`** (`✓ OK`)
  - Sky-up cumulus view (`1280×720`): **`gpu.clouds = 1.30 ms`** (`✓ OK`)
  - Low-sun sunset view (`1280×720`): **`gpu.clouds = 1.37 ms`** (`✓ OK`)
