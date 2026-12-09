# Session Log: `?flags=survival` AudioWorklet & WCAG caption bridge

- **Date:** 2026-12-09
- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1819` (`Refs #1679`, `#1698`, `#1379`)
- **Branch:** `antigravity/feat-web-survival-audio` (from `origin/main@e9076816`)

## Changes

- [`apps/web/src/survival/audio.ts`](../../apps/web/src/survival/audio.ts):
  - Implemented `createSurvivalAudioBridge(opts)` lazily bridging live survival vitals, shelter, air density, suit pressurization, and exertion onto `@arcward/audio`'s `startSurvivalAudio` (`packages/audio/src/survival/`) only after user gesture (`pointerdown`/`keydown`).
  - Stays strictly dormant (`0` GainNodes / `0` AudioWorkletNodes via `active: false`) outdoors when comfortable/unpressurized, in unpressurized hard vacuum (`airDensity <= SURVIVAL_VACUUM_DENSITY`), or muted (`effectsGain <= 0`).
  - Syncs `arcward.a11y.v1` preferences (`readStoredAudioA11yPreferences` + `subscribeAudioA11yPreferences`: `effectsGain` volume scaling & `monoAudio` collapse), sanitizes all non-finite/out-of-range inputs (`airDensity`, `warmth`, `oxygen`, `exertion`), gates edge transition cues (`pressurize`, `depressurize`, `shelter-warmth`, `hypothermia-chime`, `stamina-recover`) behind `8–12 s` cooldowns, emits `SURVIVAL_AUDIO_CUE_EVENT` + WCAG live captions on `AUDIO_CAPTIONS_CUE_EVENT`, and tears down cleanly across `onRingSwap` and `stop()`.
- [`apps/web/src/survival/boot.ts`](../../apps/web/src/survival/boot.ts):
  - Derived real movement exertion (`deltaPosS` / `dtS`) and pressurized `ship` telemetry (`app.sim?.on` `'craft'` messages) in `sampleNow()`, drove `audioBridge.sync(...)`, triggered `'shelter-warmth'` on `rest-warm` and `'visor-seal'`/`'stamina-recover'` on `respawn`, and wired `onRingSwap` / `stop()` cleanup cleanly with zero impact on Explore mode (`?flags=survival` off).
- Tests:
  - [`apps/web/src/survival/audio.test.ts`](../../apps/web/src/survival/audio.test.ts): dormant idle/vacuum zero-node invariants, pressurized suit activation + WCAG captions, cold/shelter/recovery cue edges + cooldowns, `arcward.a11y.v1` `effectsGain`/`monoAudio` sync, `NaN`/`Infinity` sanitization, and `onRingSwap`/`stop()` teardown.
  - [`apps/web/src/survival/boot.test.ts`](../../apps/web/src/survival/boot.test.ts): end-to-end `boot` -> shelter transition + `craft` ship pressurization cues + WCAG captions, and `measureBudget` poll timing (`[web-survival-flag] sampleNow: 3.14 us/poll` vs `400 us` real / `4000 us` 10x CI limit).

## Verification

- `pnpm exec biome check apps/web/src/survival/ docs/log/2026-12-09-web-survival-audio.md`: PASS (`0` issues)
- `pnpm --filter @arcward/web run typecheck`: PASS (`tsconfig.json` & `tsconfig.node.json`)
- `pnpm --filter @arcward/web run lint`: PASS (`331` files, `0` issues)
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot src/survival/`: **2/2 files, 6/6 tests PASS** (`sampleNow: 3.14 us/poll`, `0` raw `performance.now()` in `*.test.ts`)
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot`: `98/99` files (`440/441` tests PASS; unrelated pre-existing fast-CPU flake in `src/integration/start-view.test.ts:211`, tracked under open `#1800`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/web run build`: PASS (`vite build` in `617 ms`)
