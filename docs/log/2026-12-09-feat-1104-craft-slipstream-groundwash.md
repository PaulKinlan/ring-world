# 2026-12-09 — `feat(render/craft)` (`#1104`, `Refs #331`): volumetric boost slipstream ribbons, orbital wake shimmer & low-altitude ground-wash dust

- **Agent:** `[antigravity gemini-4-neon-high]` (`render-post`)
- **Issue:** `#1104` (`Refs #331`, strictly behind `?flags=craft`, OFF by default)
- **Branch:** `antigravity/feat-1104-craft-slipstream-groundwash`

## What changed

Purely additive visual boost & atmospheric feedback strictly inside `packages/render/src/craft/**` (zero `@arcward/core` edits, zero uniform buffer growth — uses the existing two reserved `vec4<f32>` slots in `CraftParams` `128 B` and signed `colorAlpha.w` style encoding in `CraftTrailInstance` `32 B`, zero extra draw calls, coalesced into depthless `sharedColorPass`):

1. **`packages/render/src/craft/particles.ts`**:
   - Added physically-grounded `groundWashIntensity`, `slipstreamIntensity`, and `orbitalWakeIntensity` on `CraftVisualState` and packed into `CraftParams.washAndSlip` (`uniforms[24..27]`) + `CraftParams.washTint` (`uniforms[28..31]`):
     - **`groundWashIntensity`:** altitude- and atmosphere-attenuated downwash across `suit` (`<= 8 m` boosting), `flycycle` (`<= 12 m`), and `ship` (`<= 45 m`); exact **`0` in vacuum** (`airDensity === 0`) and exact **`0` at high altitude**; attenuated under `prefers-reduced-motion` (`washAlphaScale = 0.35`).
     - **`slipstreamIntensity`:** smooth volumetric boost & sprint slipstream intensity across `suit`, `flycycle`, and `ship`; ribbon instances strictly confined to outer peripheral margins (`|xNdc| >= 0.72` / bottom `<= 14%` band, leaving central `60% × 67%` sightline `100%` unobstructed) and completely suppressed (`0` streak instances) under `prefers-reduced-motion`.
     - **`orbitalWakeIntensity`:** high-altitude orbital velocity (`6–35 km`) or thin-air boost wake shimmer on `ship`, strictly independent of atmospheric `machGlow` (which remains exact `0` in vacuum).
   - Encodes volumetric slipstream ribbons with signed negative `colorAlpha.w` and volumetric dust/spray puffs with positive `colorAlpha.w` inside the existing `64` (hero) / `32` (laptop) instance pool (zero allocations).
2. **`packages/render/src/craft/craft.wgsl`**:
   - Renamed `reserved0`/`reserved1` -> `washAndSlip`/`washTint` (`128 B` unchanged).
   - Upgraded `fsTrail` to render crisp aerodynamic volumetric slipstream ribbons (bright core filament `exp(-v^2 * 11)` + soft outer sheath + longitudinal head-to-tail taper) for `colorAlpha.a < 0`, and softly curled billowy ground-wash dust/spray puffs (frozen under `reducedMotion`) for `colorAlpha.a > 0`.
   - Upgraded `fsFrame` with sunlit low-altitude ground-wash dust/mist perimeter veil (exact `0` in vacuum/high altitude) and ionized cyan-violet orbital wake shimmer on `ship` outer canopy perimeter strips (frozen under `reducedMotion`, `0` center occlusion).
3. **`packages/render/src/craft/pass.ts`**:
   - Added additive `groundWashIntensity`, `slipstreamIntensity`, and `orbitalWakeIntensity` fields to `CraftPassStats`.
4. **Tests (`craft.test.ts` + `pass.browser.test.ts`)**:
   - Added Node unit tests covering volumetric ribbon placement (`|xNdc| >= 0.72`), exact `0` dust in vacuum and at high altitude, orbital wake shimmer with `machGlow === 0`, and `reducedMotion` suppression/attenuation.
   - Added WebGPU Chromium browser test verifying low-altitude ship dust vs orbital vacuum wake shimmer, `0` center sightline occlusion, `reducedMotion` `drawnTrails === 0`, and `@arcward/perfkit` `measureBudget` frame-encode check (`0` raw `performance.now()` assertions).

## Verification & Apple Metal 3 Measurements

- `node tools/check/src/cli.ts`: **PASS** (layers, imports, determinism, task files, wgsl).
- `pnpm exec biome check packages/render/src/craft`: **7/7 PASS** (`0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck` & `pnpm --filter @arcward/web typecheck`: **PASS**.
- `pnpm --filter @arcward/web build`: **PASS** (`467` modules, `434 ms`).
- `@arcward/render` Node `src/craft/`: **2/2 files, 10/10 tests PASS**.
- Headless Chromium WebGPU (`chromium-isolated`, Apple Metal 3):
  - `src/craft/pass.browser.test.ts`: **3/3 PASS** (`1.87 s`).
  - Worst-case 60-instance boosting low-altitude ship `measureBudget`: **`0.0250 ms`** raw / **`0.0250 ms`** normalised (`runnerFactor = 1.00`, **`10×` under `0.250 ms` budget**).
- `pnpm bench --visual --hardware` (`apple · metal-3`, `1920x1080`): **4/4 PASS**:
  - `ref-first-light`: `0.08%` changed (`mean Δ=0.18`)
  - `ref-from-the-ridge`: `0.01%` changed (`mean Δ=0.04`)
  - `ref-into-the-star`: `0.13%` changed (`mean Δ=0.17`)
  - `ref-long-dusk`: `0.02%` changed (`mean Δ=0.02`)
