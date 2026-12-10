# 2026-12-09 — Upper-Atmosphere Grazing Rim Meteors & Ionized Twilight Bolides (`?flags=rim-meteors`)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/feat-render-rim-meteors`
- **Scope:** Strictly inside `packages/render/src/rim-meteors/**` + this log file (zero edits to `packages/core`, other render passes, or `pnpm-lock.yaml`).

## What was built

Added a flag-gated, auto-discovered WebGPU render pass (`?flags=rim-meteors`, order `268 = PASS_ORDER.sceneCopy - 2`) that renders upper-atmosphere grazing meteors and ionized twilight bolides skimming high across the open Ringworld sky vault:

1. **Deterministic Sky-Vault Stream Scheduler (`packages/render/src/rim-meteors/placement.ts`):**
   - Schedules up to `RIM_METEOR_MAX_ACTIVE = 12` concurrent short-lived grazing meteor arcs (`1.1–2.4 s` luminous lifetime inside `4.8–11.5 s` periodic cycles, deterministic `mix64`/`u01` seeded from `ring.seed`, zero `Math.random`/`Date.now`).
   - High-altitude tangent-frame geometry (`24–62 km` altitude, `38–110 km` distance along the ring sky vault, grazing radiant tangent aligned with the spinward orbital infall vector and subtle altitude/cross-ring spread).
   - Strict `0`-draw fast-skip (`rimMeteorsSkipReason`):
     - `'cylinder-shielded'` on closed O'Neill cylinders (`ring.ends === 'caps'`) — completely enclosed habitats never see atmospheric meteors.
     - `'airless'` on airless worlds (`atmosphere.density <= 0.02`).
     - `'wrecked'` on `ring.state === 'wrecked'`.
     - `'daylight'` during bright midday (`sunVisible > 0.25 && sunDirZ > 0.08 rad`), while active during twilight, night, shadow-square eclipses (`sunVisible <= 0.25`), and archlight!
   - Smooth twilight/night visibility ramp (`computeMeteorSkyGain`) peaking at deep night/eclipse (`1.0`) and softly fading across dusk/dawn.
   - Pre-allocated zero-allocation scratch buffer (`createRimMeteorsPackScratch`, `packRimMeteorsInto`, `16` floats / `64 B` per instance).
2. **Ionized Ablation Ribbon Shader (`packages/render/src/rim-meteors/rim-meteors.wgsl`):**
   - View-aligned camera-facing streak ribbon (`6` vertices per instance) expanding smoothly along the meteor's grazing velocity vector with distance-aware screen-width clamping so streaks stay crisp and razor-fine without sub-pixel aliasing.
   - Bright hot white-gold ablation head tapering into ionized spectral plasma trails (emerald-cyan oxygen, golden-amber sodium, and pale sapphire nitrogen bands) with subtle wake-fragment scintillation.
   - Supports `shader-f16` packed varyings (`alias rmf16 = f16`) with automatic `f32` fallback, zero `pow()` calls, zero derivatives before early-out, and WCAG-calm HDR additive intensity cap (`<= 0.95` head / soft tail falloff).
3. **Coalesced Single-Draw Render Pass (`packages/render/src/rim-meteors/pass.ts`):**
   - Auto-discovered at `order = 268` (`PASS_ORDER.sceneCopy - 2`, unused slot inside the `[200, 270)` opaque-to-sky coalesced pass band).
   - Coalesces directly into `ctx.sharedColorPass` with additive HDR blending (`one + one`), `depthWriteEnabled: false`, and reversed-Z `depthCompare: 'greater-equal'` so terrain ridges, mountains, and rim walls naturally occlude low grazing meteors with zero leaks.
   - Zero per-frame heap allocations in `encode()`, dirty-tracked uniform upload, and exact `0`-pixel `prefers-reduced-motion` freeze (`RIM_METEOR_FROZEN_TIME_S = 14.5`, `motionScale = 0`).
4. **Tests (`pass.test.ts` & `pass.browser.test.ts`):**
   - Node unit suite (`5/5` tests): deterministic slot scheduling, O'Neill/airless/wrecked/daylight `0`-draw skips, twilight/eclipse activation, `reducedMotion` freeze, WGSL structural guards (zero `pow()`, `f16` + `f32`), shared-pass coalescing, and CPU pack budget.
   - Real Apple Metal 3 Chromium WebGPU suite (`3/3` tests): `shader-f16` & `f32` compilation, O'Neill cylinder `0`-draw & `0`-px parity, midday `0`-draw skip, coalesced twilight/night render (`lastCoalesced === true`, `1` draw call), live streak motion vs exact `0`-px `reducedMotion` freeze, reversed-Z foreground occlusion (`0` leaked pixels), and `1080p high` `timestamp-query` GPU timing with SwiftShader software-adapter guard (`0` GPU validation errors).

## Measurements & Verification

- `node tools/check/src/cli.ts`: **PASS (`15/15` checks)**
- `biome check packages/render/src/rim-meteors/`: **PASS (`4` files, `0` errors, `0` warnings)**
- `tsc -p packages/render/tsconfig.json --noEmit`: **PASS (`0` errors)**
- `@arcward/render` Node Vitest (`src/rim-meteors/pass.test.ts`): **5/5 PASS**
  - `[rim-meteors] CPU pack: ms=0.0192–0.0281 normalised=0.0192–0.0281 (factor=1.00)` (budget `< 0.40 ms`)
- `@arcward/render` Chromium WebGPU (`chromium-isolated`, Apple Metal 3, `src/rim-meteors/pass.browser.test.ts`): **3/3 PASS (`264 ms`)**
  - `[rim-meteors] gpu.rim-meteors 1080p high (f16=true, sw=false, drawn=3, calls=1): p50=0.0314–0.0555 ms` (budget `< 0.06 ms` p50, `0` GPU validation errors, `0` leaked occlusion pixels, `0`-px `reducedMotion` freeze).
