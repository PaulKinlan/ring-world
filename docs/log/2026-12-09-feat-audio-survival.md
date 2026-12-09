# 2026-12-09 — feat-audio-survival (`#1666`)

- **Tool & model:** `[antigravity gemini-flash-next]` (`render-sky` worker)
- **Issue:** `#1666` (`feat(audio/survival): procedural AudioWorklet visor breath, heartbeat, shelter warmth & suit cues (?flags=survival)`)
- **Task Spec:** `docs/tasks/audio-survival.md`
- **Branch:** `antigravity/feat-audio-survival`

## What I did

Implemented Wave M5-A/B **`audio-survival`** (`?flags=survival`) cleanly inside `packages/audio/src/survival/**`, `packages/audio/src/index.ts` (alphabetical re-exports between `./stings/` and `./system-space/` added cleanly after `#1607` merged on `origin/main`), and `docs/tasks/audio-survival.md`:

1. `packages/audio/src/survival/types.ts`:
   - `AUDIO_SURVIVAL_FLAG = 'survival'`, `BUDGET_SURVIVAL_AUDIO_BLOCK_MS = 0.25`, `SURVIVAL_VACUUM_DENSITY = 0.005`, `SURVIVAL_CUE_KINDS`, `sanitizeSurvivalAudioParams`, `mergeSurvivalAudioParams`, and WCAG directional caption helper `formatSurvivalCue`.
2. `packages/audio/src/survival/protocol.ts`:
   - `SURVIVAL_PROCESSOR = 'arcward-survival'` and typed port messages (`params | trigger | stats | stop`).
3. `packages/audio/src/survival/voice.ts`:
   - `SurvivalVoice`: pre-allocated SoA pool (`8` polyphonic cue slots, `0` heap allocations inside `trigger()` / `render()`), dual-lobe bandpass visor respiration, cardiac lub-dub pulse modulated by exertion/cold/hypoxia, warm shelter hearth drone, exact `0` vacuum external bleed (`airDensity <= 0.005` drains external cues while preserving internal pressurized visor/suit cues), quantum smoothing (`12 Hz`), `mono` L=R downmix, and clamped `frames` guard.
4. `packages/audio/src/survival/worklet.ts` & `packages/audio/src/survival/start.ts`:
   - `'arcward-survival'` `AudioWorkletProcessor` plus lazy `startSurvivalAudio(ctx, opts)` starting strictly dormant (`active: false` creates `0` `GainNode`/`AudioWorkletNode`), preserving configured `targetVolume` across `setActive(false) -> setActive(true)`, `#startGen` async cancellation guard across `addModule`, `onCue` directional captions, and clean `safeTeardownWorklet`.
5. `packages/audio/src/survival/{survival.test.ts,start.browser.test.ts}`:
   - Unit checks (clamping, vacuum external silence vs internal visor cues, mono collapse, dormant gate, `targetVolume` restoration, Rule-9 `measureBudget` with zero raw `performance.now()`) + real Chromium `OfflineAudioContext` verification.

## Verification & measurements

- `pnpm biome check --write packages/audio/src/index.ts packages/audio/src/survival/`: `8/8` clean (`0` errors/warnings)
- `pnpm --filter @arcward/audio exec vitest run --project node`: `25/25` files (`143/143` tests) PASS (after merging `origin/main@9856fa4f`)
  - `[audio-survival] block(128)`: `0.0091 ms/block` (`factor 1.63`, real budget `0.25 ms`, `2.5 ms` CI ceiling)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/survival/start.browser.test.ts`: `1/1` PASS (`53 ms` test / `1.62 s` total)
- `node tools/check/src/cli.ts`: `repo checks passed: layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`
- `pnpm turbo run typecheck lint --affected`: PASS across `3` packages (`//`, `@arcward/audio`, `@arcward/web`)
- `pnpm --filter @arcward/web build`: PASS (`990 ms`)
