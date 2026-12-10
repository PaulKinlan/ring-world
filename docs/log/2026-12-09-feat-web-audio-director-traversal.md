# 2026-12-09 — Wire Live `traversal-audio` into `?flags=audio-director`

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-audio-director-traversal`

## What was built

Wired `@arcward/audio`'s freshly merged `startTraversalAudio` (`#2571`, 6-surface procedural footsteps, jump push-offs, velocity-scaled landing impacts & glider/flight aero-slipstream) cleanly into `apps/web/src/audio-director/` (`?flags=audio-director`), keeping `apps/web/src/flags/audio-director.ts` 100% cold-boot-diet safe (zero edits to `packages/audio/`, `flags/audio-director.ts`, `packages/core`, or `pnpm-lock.yaml`):

1. **`apps/web/src/audio-director/types.ts`:**
   - Added pure deterministic helpers `classifyTraversalMode(simMode, grounded, horizontalSpeedMps, verticalSpeedMps)` (`walk` / `sprint` / `dash` / `glider` / `airborne` / `fly`) and `resolveTraversalSurfaceForPose(spec, pos, groundH, aglM)` (`metal` on O'Neill Option B cylinder mullions & window strips, plus `shallow_water`, `sand`, `snow`, `rock`, `grass`).
   - Extended `AudioDirectorStatus` with additive `traversal` telemetry and exposed `controller.traversal` (`TraversalAudioHandle | null`).
2. **`apps/web/src/audio-director/boot.ts`:**
   - Starts `startTraversalAudio(ctx, director.categoryInput('footsteps') ?? director.masterOutput, ...)` on gesture `unlock()` when `AudioWorklet` is available (graceful fallback on missing `AudioWorklet` or rejected `ready`, never closing shared `ctx`).
   - Computes 120 Hz ProMotion-safe (`>= 15 ms` accumulation window, `<= 500 m` teleport guard) wrap-safe `deltaPosS` ground speed, vertical speed, yaw-rate bank angle, grounded state, and surface material inside `app.sim.on('view')`, calling both `traversalHandle.setParams(...)` and `traversalHandle.advanceCadence(...)`.
   - Resets velocity anchor & `traversalHandle.reset()` on `app.onRingChange` (updating `airDensity = 0` for vacuum rings), syncs `a11y-settings` (`monoAudio`, `effectsGain`, `reducedMotion`, `prefers-reduced-motion`) + master mute, and stops cleanly & idempotently on `stop()`.
3. **`apps/web/src/audio-director/audio-director.test.ts`:**
   - Added full integration test verifying `director.categoryInput('footsteps')` connection, 120 Hz (`8 ms`) sprint cadence (`~9.5 m/s`), airborne `glider` descent, O'Neill Option B `metal` mullion & Ringworld surface classification, vacuum `airDensity = 0` ring swap, `a11y` sync + mute, `AudioWorklet` rejection fallback, and idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`15/15`)
- `biome check apps/web/src/audio-director/`: PASS (`3` files, `0` issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (`0` errors)
- `@arcward/web` Node Vitest (`audio-director`, `bundle-diet`, `flags`, `flag-hub/catalog`): PASS (`4/4` files, `17/17` tests)
- `vite build apps/web`: PASS
