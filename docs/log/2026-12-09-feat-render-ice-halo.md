# 2026-12-09 — Physical 22° Atmospheric Ice-Crystal Halo & Twin Sundogs (`?flags=ice-halo`)

- **Agent:** Antigravity (`gemini-4-neon`, swarm worker `bank-lip`)
- **Branch:** `antigravity/feat-render-ice-halo`
- **Scope:** Strictly inside brand-new `packages/render/src/ice-halo/**` + this session log (zero edits to `packages/core`, `sky/`, `arch-optics/`, `sky-delighters/`, `sun-shafts/`, `thermal-plumes/`, `valley-mist/`, `shore-glow/`, or `pnpm-lock.yaml`).

## Summary

Added a self-contained, auto-discovered opt-in sky-only optical spectacle pass (`?flags=ice-halo`, `ICE_HALO_PASS_ORDER = SKY_PASS_ORDER + 7 = 267`, right after `SkyPass`/`HifiSkyPass` `260`, `ArchOpticsPass` `262`, and `SkyDelightersPass` `265`, and before `scene-copy` `270`, `water` `280`, `atmosphere` `300`, and `clouds` `310`):

1. **`packages/render/src/ice-halo/model.ts`** (zero GPU deps, zero per-frame allocations):
   - Altitude & ring-climate strength curve (`computeIceHaloStrength`): delicate base high-cirrus halo at sea level (`0.34`), strengthening gracefully as you fly high (`> 350 m` AGL, reaching full strength around `1,100 m`), boosted on cooler/moist rings.
   - Horizontal twin sundogs (parhelia) curve (`computeSundogStrength`, `computeParhelionCos`): peaks at low-to-mid solar elevations (`0°..45°`), widens angular cosine physically from `22.0°` near the horizon toward `24.8°` at mid-elevation, and fades cleanly near solar zenith.
   - Strict `0`-draw fast-skip on airless worlds (`density <= 0.02`), deep night (`sunVis <= 0.05`), below-horizon sun (`sunDir.z <= -0.04`), behind-camera (`dotFwd <= 0.15`), and enclosed O'Neill cylinders (`ends === 'caps'` with no sky window bands, `artificial` light, or looking into solid end-caps/land).
   - Packs `96 B` (`6 × vec4<f32>`) uniforms with `timeS = 0` under `reducedMotion` (`0`-byte exact freeze) and WCAG-calm `0.35` max HDR radiance cap.
2. **`packages/render/src/ice-halo/ice-halo.wgsl`**:
   - Hardware early-Z sky-only fullscreen triangle at reversed-Z `z = 0.0` (`depthCompare: 'equal'`, `depthWriteEnabled: false`, additive blend) — foreground terrain, mountains, trees, craft, and clouds never get painted over.
   - Per-channel hexagonal ice-crystal minimum-deviation asymmetric Gaussians (`IH_COS_R = 0.9302` ~`21.54°`, `IH_COS_G = 0.9281` ~`21.84°`, `IH_COS_B = 0.9254` ~`22.26°`) with authentic dark inner sky inside `< 21.5°`, subtle upper/lower tangent-arc brightening, horizontal twin parhelia with outward parhelic tails, and gentle drifting cirrus veil modulation.
   - Zero textures, zero `pow()`, zero screen-space derivatives (`dpdx`/`dpdy`/`fwidth`), all `smoothstep(lo < hi)`.
3. **`packages/render/src/ice-halo/pass.ts`**:
   - Auto-discovered `IceHaloPass` (`flag = 'ice-halo'`, `order = 267`) coalescing directly into `ctx.sharedColorPass` whenever `shared?.hasDepth` is true (zero extra render passes/textures, zero per-frame allocations), stale async init cancellation, `setActive`, `setReducedMotion`, `setDebugOverride`, and clean `destroy()`.
4. **`packages/render/src/ice-halo/{pass.test,pass.browser.test}.ts`**:
   - Node tests covering auto-discovery, altitude/climate/parhelia physics, all skip paths (`vacuum`, `night`, `below-horizon`, `behind-camera`, `cylinder-enclosed`, `inactive`), sharedColorPass coalescing, `0`-byte `reducedMotion` freeze, lifecycle cancellation, and WGSL audit.
   - Real Apple Metal 3 Chromium WebGPU test verifying dark inner sky (`0` RGB), symmetric twin sundogs exceeding top circular ring mean brightness, genuine inner-red (`r > b`) -> outer-blue (`b > r`) prismatic dispersion, hardware early-Z foreground occlusion (`0` leaked pixels), `0`-byte `reducedMotion` freeze across `+60 s`, behind-camera/night/vacuum `0`-draw skips, and `1080p high` warm frame CPU timing.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`15/15` repo checks incl. `wgsl`, `layers`, `exports`, `perf-now`, `ui-hygiene`, `content-manifest`)
- `./node_modules/.bin/biome check packages/render/src/ice-halo/`: PASS (`4` files, `0` issues)
- `./node_modules/.bin/tsc -p packages/render/tsconfig.json --noEmit`: PASS (`0` errors)
- `@arcward/render` Node Vitest (`src/ice-halo/pass.test.ts`, `src/frame/passes.test.ts`): PASS (`2/2` files, `5/5` tests)
- `@arcward/render` real Apple Metal 3 Chromium WebGPU (`--project chromium-isolated src/ice-halo/pass.browser.test.ts`):
  - **1/1 PASS (`140 ms`)**, `0` GPU validation errors
  - **`1080p high` warm frame CPU:** **`0.065 ms`** (`< 0.10 ms` budget)
  - Dark inner sky: **`0` RGB**; Foreground early-Z depth `0.5` leak: **`0` RGB**; `reducedMotion` `+60 s` diff: **`0` bytes**
