# Fix flying visual artifacting (#6280)

- **Date:** 2026-12-14
- **Author:** `[antigravity]`
- **Issue:** #6280
- **Branch:** `antigravity/fix-6280-flying-artifacting`

## Root causes fixed

1. **Active Halton jitter and false resets during high-speed flight (`packages/render/src/frame/uniforms.ts`, `packages/render/src/frame/hifi-hooks.ts`):**
   - `FrameUniformWriter.write()` previously applied Halton sub-pixel jitter `(jx, jy)` to `viewProj` before computing `teleported`/`reset`, so temporal-reset frames discarded history while still jittering +/-0.5 px every frame (sub-pixel boiling).
   - Moved reset detection ahead of jitter application and zeroed `(effJx, effJy)` on `this.teleported` frames (leaving initial frame 0 unchanged).
   - Raised `TELEPORT_RESET_M` from `100` m to `1000` m so continuous high-speed flight (Fly mode and Ship boost, where `buildPrevViewProj` float64 cylindrical reprojection stays exact) no longer triggers per-frame temporal resets on every fast frame or stutter.
2. **Stale prev-frame Hi-Z pyramid on temporal-reset frames (`packages/render/src/frame/nextgen-hooks.ts`, `packages/render/src/frame/renderer.ts`):**
   - When `shouldResetHistory` is true (teleport, ring switch, resize), `prevViewProj` resets to current `unjitteredViewProj` while `TreePass` and `GroundCoverPass` still held the previous frame's Hi-Z pyramid with `usePrevViewProj = true`, falsely culling visible trees and groundcover against stale depth.
   - Passed `shouldResetHistory` into `NextGenFramePlumbing.prepareFrame()` to unbind stale Hi-Z from target passes before `preparePrepass()` runs; `afterPass()` re-binds the freshly built pyramid after `PrepassPass`.
3. **Full-screen 5-tap box blur pulse on reset frames (`packages/render/src/resolve/resolve.wgsl`):**
   - On `resetHistory` frames (`weight = 0`, `fromSample = 0`, `alpha = 1`), `needSoft` previously evaluated `true` and replaced every pixel with the 5-tap neighborhood mean `m1` on `R_LOW_QUALITY` (or an unnecessary bilinear fetch on 1:1 native-scale frames).
   - Guarded `needSoft` with `!(resetHistory && (R_SCALE_ONE || R_LOW_QUALITY))` while preserving High-quality upscaling bilinear filtering.
4. **Behind-camera slipstream vertex collapse (`packages/render/src/craft-slipstream/slipstream.wgsl`):**
   - Changed culled/degenerate clip position from `vec4(0.0, 0.0, -1.0, 1.0)` (NDC screen center) to offscreen `vec4(2.0, 2.0, 2.0, 1.0)`.
   - Evaluated Mach ring near-plane clearance uniformly across all 4 quad vertices and clipped wingtip ribbon segments uniformly against `w = 0.15` (with lateral edge clamping) so trailing wake ribbons behind the camera never stretch spikes to screen center.

## Scope note

This PR addresses temporal reset jitter / `TELEPORT_RESET_M`, stale prev-frame Hi-Z on reset frames, `resolve.wgsl` low-quality / native-scale reset blur, and behind-camera slipstream quad collapse (`Refs #6280`). `WaterPass`/`CraftPass` reactive mask / motion vector writes and `FROXEL_TELEPORT_RESET_M` remain open on `#6280` for a separate follow-up PR.

## Verification

- Updated regression tests in `packages/render/src/frame/hifi-targets.test.ts` and `packages/render/src/frame/nextgen-hooks.test.ts`.
- Verified `max-loc` caps (`renderer.ts` at 1866 <= 1867).
- Verified uncached `@arcward/render` Chromium/Metal 3 hardware WebGPU browser suite + full `pnpm check` after merging latest `origin/main` (including `#6276` `resolve.wgsl`); exact-head SHA and suite counts recorded on PR #6290.

### Explicit resets and hull transitions

A renderer reset clears the writer's previous-frame state before supplying
resetHistory. Suppress jitter on that signal even when teleported is false,
while preserving ordinary first-frame jitter. Drop the bound depth pyramid
on a hull side change because the exterior skips the prepass. The first
interior prepass will repopulate it. Both cases failed on b9270183b.
The frame uniform and next-gen hook suites now pass all 16 tests, including
the following frame's previous jitter and a round trip through HullFrameGate.
Render typecheck and Biome passed locally.
