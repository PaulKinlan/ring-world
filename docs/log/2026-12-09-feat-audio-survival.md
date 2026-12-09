# 2026-12-09 — feat-audio-survival (`#1666`)

- **Tool & model:** `[antigravity gemini-flash-next]` (`render-sky` worker)
- **Issue:** `#1666` (`feat(audio/survival): procedural AudioWorklet visor breath, heartbeat, shelter warmth & suit cues (?flags=survival)`)
- **Task Spec:** `docs/tasks/audio-survival.md`
- **Branch:** `antigravity/feat-audio-survival`

## What I did

Implemented Wave M5-A/B **`audio-survival`** (`?flags=survival`) cleanly inside `packages/audio/src/survival/**` + `docs/tasks/audio-survival.md` (holding the additive `./survival/*` export in `packages/audio/src/index.ts` cleanly until `#1607` lands):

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

- `pnpm biome check --write packages/audio/src/survival/`: `7/7` clean (`0` errors/warnings)
- `pnpm --filter @arcward/audio exec vitest run --project node`: `24/24` files (`137/137` tests) PASS
  - `[audio-survival] block(128)`: `0.0115 ms/block` (`factor 1.00`, real budget `0.25 ms`, `2.5 ms` CI ceiling)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/survival/start.browser.test.ts`: `1/1` PASS (`53 ms` test / `1.62 s` total)
- `node tools/check/src/cli.ts`: PASS
- `pnpm turbo run typecheck lint --affected`: `10/10` PASS (`121/121` `@arcward/audio` files)
- `pnpm --filter @arcward/web build`: PASS (`1.08 s`, `708` modules)
