# Session log: M2 craft first-person visual polish & seam-free Mach/pulse rendering (#331)

- **Date:** 2026-12-08 (UTC 2026-12-09T05:08Z)
- **Tool / model:** `[antigravity gemini-4-neon]` (`m2-craft`)
- **Branch:** `antigravity/feat-331-render-craft-polish`
- **Issue:** Refs `#331` (`docs/tasks/render-craft.md`)

## What was done

Audited the live Apple Metal 3 captures of `CraftPass` (`packages/render/src/craft/`) and resolved visual defects while upgrading first-person material & lighting fidelity strictly within the existing `128 B` uniform buffer, `32 B` trail instance stride, `<= 14%` lower occlusion cap, and `0%` central sightline occlusion:

1. **Eliminated the rectangular `PERIMETER_RECTS` Mach shimmer box seam (`craft.wgsl`):**
   - Replaced the discontinuous `max(edgeX, edgeY)` perimeter falloff with a C2-smooth unified border distance (`1 - (1 - fx^2)(1 - fy^2)`) that reaches exact `0` strictly inside every perimeter quad boundary (`x = 0.08`, `y = 0.14`, `y = 0.93`).
   - Composited exterior atmospheric Mach plasma and subtle exospheric vacuum pulse-drive rim glow (`pulseDriveGlow = boostRamp * (1 - effectiveAir)`) **behind** the opaque canopy framing so struts stay crisp in silhouette with warm/cool rim bounce on outer bevels.
2. **Upgraded metallic cockpit/cowl SDF geometry & view-space star lighting (`craft.wgsl`):**
   - Replaced blurry `0.013` smoothsteps with `FrameUniforms.viewport.w`-driven pixel-sharp anti-aliasing (zero `fwidth` / non-uniform control-flow hazards).
   - Projected `frame.sunDir.xyz` into cockpit view space via `frame.viewProj` rows 0, 1, and 3 to drive curved normal lighting, specular chamfer bevels, Fresnel sky/ground bounce, and subtle canopy/windscreen glass catchlights.
   - Replaced hard-clamped bank shift with smooth `0.026 * tanh(...)` saturation so banked cowls and nose bows curve cleanly without kinks or clipping.
   - Unified the ship canopy opening into a single SDF (`openDist = min(dNose, dHeader, dPillar)`) so all four corners miter seamlessly with zero "+" bevel cross-over.
   - Sculpted the flycycle cowl with anchored swept stabilizer winglets, contour-aligned brushed titanium sheen, recessed intake louvers, a subtle curved Fresnel windscreen rim, and a 10-segment cyan-to-amber capacitor bar with a center roll pip.
3. **Perspective-radial HDR boost streaks & velocity-swept skim wakes (`particles.ts`, `craft.wgsl`):**
   - Packed `pulseAndMotion` (`pulseDriveGlow`, `trailRadialMode`, `altNorm`, `speedFeel`) into the existing `reserved0` uniform slot (`outUniforms[24..27]`).
   - Rotated ship boost streaks along their aspect-corrected radial vector from screen center (staying strictly outside the central 60% sightline) and swept flycycle water/land wake ribbons outward from beneath the cowl flanks.
4. **Tests & real Apple Metal 3 verification:**
   - Extended `packages/render/src/craft/craft.test.ts` (vacuum `pulseDriveGlow`, `trailRadialMode`, central-sightline clearance) and `packages/render/src/craft/pass.browser.test.ts` (inner Mach boundary seam test `seamDelta <= 4` and vacuum pulse boost WebGPU pixel verification).
   - Verified on `apple · metal-3`: all coalesced scenarios `0.000 / 0.000 ms`, standalone `1080p` `0.179 / 0.187 ms` (`<= 0.45 ms`), standalone `1440p` `0.346 / 0.401 ms` (`<= 0.45 ms`), flash-check `0.25 Hz <= 3.0 Hz`, `0` console/page/WebGPU errors, and visually inspected all 4 updated captures in `docs/log/gpu/2026-12-08-render-craft/`.

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/render typecheck`: PASS
- `biome check packages/render/src/craft/`: PASS
- `pnpm --filter @arcward/render exec vitest run src/craft/craft.test.ts src/craft/wiring.test.ts`: 9/9 PASS
- `pnpm --filter @arcward/render exec vitest run src/craft/pass.browser.test.ts`: 2/2 PASS (Chromium WebGPU)
- `node tools/bench/gpu-checks/render-craft.ts --flash-check --out=docs/log/gpu/2026-12-08-render-craft`: PASS (`apple · metal-3`, `0` errors)
