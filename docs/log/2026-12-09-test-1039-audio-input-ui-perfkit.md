# Session Log: Migrate `@arcward/audio`, `@arcward/input`, and `@arcward/ui` Timing Tests onto `measureBudget` (`Refs #1039`)

- **Date:** 2026-12-09
- **Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Branch:** `antigravity/test-1039-audio-input-ui-perfkit`
- **Issue:** `Refs #1039` (disjoint `audio` + `input` + `ui` slice, built on top of merged dependencies PR `#1045`)

## What Was Done

Migrated all hand-timed `performance.now()` CPU-budget assertions across `packages/audio`, `packages/input`, and `packages/ui` onto calibrated `measureBudget` from `@arcward/perfkit` (switching non-budget wall-clock cadence/deadline/timestamp calls to `Date.now()`):

- **`packages/audio` (5 files — `0` `performance.now()` test calls remaining):**
  - `src/ambience/voice.test.ts` (`AmbienceVoice.render`, budget `0.15 ms`, 10× guard `1.5 ms`)
  - `src/chimes/chimes.test.ts` (`ChimeVoice.render`, budget `0.15 ms`, 10× guard `1.5 ms`; seqlock deadline -> `Date.now()`)
  - `src/echo-stones/echo-stones.test.ts` (`EchoStoneVoice.render`, budget `0.10 ms`, 10× guard `1.0 ms`)
  - `src/seqlock.test.ts` (torn-read deadlines -> `Date.now()`)
  - `src/soundscape/voice.test.ts` (`SoundscapeVoice.render`, budget `0.25 ms`, 10× guard `2.5 ms`)
- **`packages/input` (2 files — `0` `performance.now()` test calls remaining):**
  - `src/input.browser.test.ts` (`1,000` events budget `2 ms` / 10× `20 ms`; `2-pad` gamepad poll budget `0.1 ms` / 10× `1.0 ms`)
  - `src/touch.browser.test.ts` (`1,000` touch `pointermove` events budget `2 ms` / 10× `20 ms`)
- **`packages/ui` (11 files — `0` `performance.now()` test calls remaining outside `atlas/panel.browser.test.ts`, intentionally skipped while PR `#1061` is open):**
  - `src/a11y.browser.test.ts`, `src/layout-overlap.browser.test.ts` (`Date.now()`), `src/mobile-layout.browser.test.ts`, `src/mount.browser.test.ts` (cadence loop -> `Date.now()`; update pass, cold mount, active perf-hud, and per-panel checks -> `measureBudget`)
  - `src/panels/artifacts/artifacts.browser.test.ts`, `src/panels/audio-captions/captions.browser.test.ts`, `src/panels/cairns/cairns.browser.test.ts`, `src/panels/craft/panel.browser.test.ts`, `src/panels/presence/presence.browser.test.ts`, `src/panels/survey-callouts/survey-callouts.browser.test.ts`, `src/panels/world-markings/markings.browser.test.ts`

## Verification

- `git grep performance.now -- 'packages/audio/**/*.test.ts' 'packages/input/**/*.test.ts' 'packages/ui/**/*.test.ts'`: only `packages/ui/src/panels/atlas/panel.browser.test.ts` (held for PR `#1061`).
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/audio` `typecheck`, `lint`, and full Node test suite: PASS
- `@arcward/input` `typecheck`, `lint`, and full Node + Chromium test suite: PASS
- `@arcward/ui` `typecheck`, `lint`, and full Node + Chromium test suite: PASS
