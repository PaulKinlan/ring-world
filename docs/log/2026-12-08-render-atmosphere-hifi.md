# 2026-12-08: `render-atmosphere-hifi` — Full Hillaire multiple scattering, froxel haze, light shafts & sky light (`#154`)

**Agent:** Antigravity (`[antigravity hydrogen-l-tf-xhigh]`)
**Issue:** `#154` (`docs/tasks/render-atmosphere-hifi.md`)
**Branch:** `antigravity/render-atmosphere-hifi-154` (from `origin/main` `ee79020`)

## Scope (`owns`)

- `packages/render/src/atmosphere-hifi/**`
- `packages/render/workbench/atmosphere-hifi.html`
- `tools/bench/gpu-checks/render-atmosphere-hifi.ts`
- `docs/log/2026-12-08-render-atmosphere-hifi.md`

(Also uses temporary local mirrors of additive `#151` `contract-render-hifi` types/constants until `@light` merges `#151`, then swaps to `@arcward/core` imports.)

## Plan

1. Inspect `demos/proof-of-look/src/` atmosphere/sky/AMBIENT implementation and M1 `sky/` + `atmosphere/` + `frame/` passes.
2. Implement CPU mirrors + unit tests first:
   - Slab transmittance matching analytic flat slab within `0.5%`
   - Energy-conserving multiple-scattering table (`albedo = 1` produces no spurious energy gain)
   - Sky-view LUT + irradiance (`SkyLightUniforms`: up/side/down + SH/ambient) continuous as star crosses the horizon (including arch contribution)
   - Aerial-perspective froxel volume (`16` laptop / `32` hero slices)
   - `apply.wgsl` froxel lookup + optional hero-tier shadow-modulated light shafts (`?flags=atmo-hifi`, untouched when flag is off)
   - Arch thin-air scattering & `archBrightness` art-dial support
3. Build interactive `packages/render/workbench/atmosphere-hifi.html` (comparing M1 vs `?flags=atmo-hifi`, star-height noon->dusk sweep, laptop vs hero tiers, reference presets).
4. Add `tools/bench/gpu-checks/render-atmosphere-hifi.ts` and measure real Apple Metal 3 performance (`laptop <= 0.9 ms` / `hero <= 1.1 ms` with LUT rebuild amortised) + inspect 5 reference views and star-height sweep PNGs.
