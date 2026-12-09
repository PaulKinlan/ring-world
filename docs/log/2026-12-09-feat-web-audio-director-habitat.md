# 2026-12-09 — Wire Live `habitat-acoustics` into `?flags=audio-director`

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-audio-director-habitat`

## What was built

Wired `@arcward/audio`'s freshly merged `startHabitatAcoustics` (`#2516`, O'Neill enclosed-cylinder FDN reverb + ring-seeded biome micro-ambience) directly into `apps/web/src/audio-director/` (`?flags=audio-director`, `#2478`) while keeping `apps/web/src/flags/audio-director.ts` 100% cold-boot-diet safe (zero edits to `packages/audio/`, `flag-hub/`, `offline-cache/`, `perf-profiler/`, `packages/core`, or `pnpm-lock.yaml`):

1. **`apps/web/src/audio-director/types.ts`:**
   - Added pure deterministic helpers: `ringSpecToHabitatRing(spec)`, `weatherDetailToStormIntensity(detail)`, and `deriveHabitatBiomeMix(groundH, aglM, oceanFraction)`.
   - Extended `AudioDirectorStatus` with additive `habitat` telemetry (`active`, `isEnclosedCylinder`, `rt60S`, `aglM`, `stormIntensity`, `reducedMotion`) and exposed `controller.habitat` (`HabitatAcousticsHandle | null`).
2. **`apps/web/src/audio-director/boot.ts`:**
   - Starts `startHabitatAcoustics(ctx, director.categoryInput('ambience') ?? director.masterOutput, ...)` cleanly on gesture `unlock()` when `AudioWorklet` is available (never closing the shared `AudioContext`, and degrading silently if `AudioWorklet` is unavailable or `ready` rejects!).
   - Dynamically feeds live `RingSpec` (`ends === 'caps'` O'Neill cylinder FDN shimmer vs `0`-wet open rings) on boot and `app.onRingChange`, live `aglM` (`> 600 m` AGL high-altitude whistle & alpine mix) and `daylight`/twilight fraction on `pollWorldState` + `sim.on('view')`, live `arcward:weather` `stormIntensity` ducking, and `a11y-settings` (`mono`, `ambienceGain`, `reducedMotion`, `prefers-reduced-motion` media query) + master mute.
   - Stops `habitatHandle` and unsubscribes all listeners cleanly and idempotently on `stop()`.
3. **`apps/web/src/audio-director/audio-director.test.ts`:**
   - Added end-to-end integration test verifying `director.categoryInput('ambience')` connection, open-ring -> O'Neill cylinder `setRing` FDN activation (`rt60S > 1.2 s`), `> 600 m` AGL + alpine biome + twilight propagation, `arcward:weather` storm intensity, `a11y-settings` `mono`/`reducedMotion`/`ambienceGain` & mute sync, graceful fallback on `AudioWorklet` rejection, and spotless idempotent `stop()`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`14/14`)
- `biome check apps/web/src/audio-director`: PASS (`3` files, `0` issues)
- `tsc --noEmit` (`apps/web/tsconfig.json` & `tsconfig.node.json`): PASS (`0` errors)
- `@arcward/web` Node Vitest (`audio-director.test.ts`, `bundle-diet.test.ts`, `flags.test.ts`, `flag-hub/catalog.test.ts`): PASS (`4/4` files, `16/16` tests)
- `vite build apps/web`: PASS (`1,424` modules, `1.31 s`)
