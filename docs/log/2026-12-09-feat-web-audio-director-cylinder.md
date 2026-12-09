# 2026-12-09 — Wire Live `cylinder-resonance` (`#2924`) into `?flags=audio-director` (`apps/web/src/audio-director/`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-audio-director-cylinder`
**Scope:** `apps/web/src/audio-director/{types,boot,audio-director.test}.ts`, `docs/log/2026-12-09-feat-web-audio-director-cylinder.md`

## What Was Built

Wired `@arcward/audio`'s 19th procedural AudioWorklet (`startCylinderResonance`, `#2924`, `arcward-cylinder-resonance`: Coriolis air-circulation & structural hull sub-bed, Option B 60° glass window-strip crystalline shimmer vs earth-damped land-strip warmth, and `0.35..0.95 R` zero-G axial-hub cavern air) directly into `apps/web/src/audio-director/` (`?flags=audio-director`, `Refs #2219`), keeping `apps/web/src/flags/audio-director.ts` untouched and 100% cold-boot-diet safe:

- **`apps/web/src/audio-director/types.ts`**:
  - Added `AUDIO_DIRECTOR_CYLINDER_BASE_GAIN` (`0.68`), `AudioDirectorCylinderStatus`, `BuildCylinderResonanceInput`, `buildCylinderResonanceSample(input)` (feeding live `ends`, `radiusM`, `gravityG`, `bands` normalizing even `6` & odd `3` -> `3L+3W`, wrap-safe `sNorm`, `inOptionBWindow`, `altitudeM`, airless `density <= 0.02` -> `0`, `wrecked`, `bigint`-safe `seed`, `reducedMotion`, `monoAudio`), `resolveAudioDirectorCylinderStatus()`, plus additive `cylinder` on `AudioDirectorStatus` & `AudioDirectorController`.
- **`apps/web/src/audio-director/boot.ts`**:
  - Lazily attaches `startCylinderResonance(ctx, director.categoryInput('ambience') ?? director.masterOutput ?? null, ...)` on `unlock()` (never closes caller `AudioContext`, graceful fallback on missing `AudioWorklet` or rejected `ready`).
  - Syncs live Option B strip crossings, vertical altitude climbing into the zero-G axial hub, `a11y-settings` (`monoAudio`, `ambienceGain`, `reducedMotion` incl. `onA11yReducedMotion` & `onReducedMotionMedia`), master mute, `onRingChange` reset, `pollWorldState`, and idempotent `stop()`.
- **`apps/web/src/audio-director/audio-director.test.ts`**:
  - Added full unit & integration test coverage pinning even `6` & odd `3` Option B parity, Land Strip -> Window Strip shimmer transition, zero-G axial flight (`0.72 R`), open-ring / airless / wrecked exact silence, `ambience` bus routing, `a11y-settings` / mute sync, ring-swap reset, idempotent `stop()` without closing caller `ctx`, and rejected-`ready` fallback.

## Verification

- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **PASS (`3` files, `0` issues)**.
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json`: **PASS (`0` errors)**.
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio-director/audio-director.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (`4/4` files, `23/23` tests, `1.20 s`)**.
- `./node_modules/.bin/vite build apps/web`: **PASS (`1,762` modules, `1.37 s`)**.
- `node tools/check/src/cli.ts`: **PASS (`16/16`)**.
