# Session Log: Wire `salar-saltflats` lazy audio-director engine (`#6452`, refs `#5375`)

- **Date:** 2026-12-15
- **Issue:** #6452 (found while diagnosing `#5375`)
- **Branch:** `antigravity/m4-audio-director-salar-saltflats`

## Goal

Wire `@arcward/audio`'s existing `startSalarSaltflats` engine lazily into `apps/web/src/audio-director/` (plus `Sound Mixer` status compatibility and `5,000 ms` grace-period idle-stop teardown) so the `salt-flats-v1` Sound Mixer `salar-saltflats` chip renders active and plays without regressing bare `/` cold-boot preload bytes.

## Plan

1. Add narrow lazy-load shim `apps/web/src/audio-director/engines/salar-saltflats.ts` and register `salarSaltflats` in `apps/web/src/audio-director/engines/loaders.ts`.
2. Add pure sample/status mapping in `apps/web/src/audio-director/model/salar-saltflats.ts` + `SALAR_SALTFLATS_VACUUM_DENSITY` local mirror in `apps/web/src/audio-director/model/thresholds.ts`.
3. Add `runtime/salar-saltflats.ts` using `attachEngineIdleStop` (`5,000 ms` grace teardown) and wire it into `model/director.ts`, `runtime/context.ts`, and `boot.ts`.
4. Add unit tests (`lazy-engines.test.ts` + `salar-saltflats.test.ts`), run Stage-1 `--browser=none` verification, then Stage-2 full `pnpm check --strict` on `[chromium-slot]`.
