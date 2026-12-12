# 2026-12-11 — Fix #5273: Calm remaining default-on standalone audio gains, wire underground-caves mute/a11y, and fix audio-compass clicks

Tool: Antigravity (`gemini-4-neon-high`), swarm worker `light`. Issue [#5273](https://github.com/PaulKinlan/ring-world/issues/5273) (`Refs #5231`).

## Audit summary (48 kHz deterministic PCM)

`#5231` calmed `AudioBus` defaults, `audio-ambience` (`0.16` / `0.08` w/ soundscape: `-53.4 / -60.6 dBFS RMS`), `audio-soundscape` (`0.18`: `-55.5 dBFS RMS`), and `audio-director` beds (`0.14–0.18`). Auditing the remaining default-on standalone `AudioContext` engines and direct Web Audio synths revealed:

| Engine | Before Gain | Before RMS / Peak | After Gain | After RMS / Peak |
| --- | --- | --- | --- | --- |
| `Ambience` / `Soundscape` (`#5231` baseline) | `0.16` / `0.18` | `-53.4` / `-55.5 dBFS` RMS | unchanged | baseline |
| `Weather` (`weather/boot.ts` + `weather/start.ts`) | `0.60` (omitted) | `-31.4` / `-16.8 dBFS` (+22 dB) | `0.24` (`DEFAULT_WEATHER_VOLUME`) | `-39.4` / `-24.8 dBFS` |
| `Fauna` (`fauna/player.ts`) | `0.65` (omitted) | `-29.8` / `-16.8 dBFS` (+24 dB) | `0.24` (`DEFAULT_FAUNA_VOLUME`) | `-38.5` / `-25.5 dBFS` |
| `Craft` (`craft/audio.ts` + `craft/player.ts`) | `0.75` | `-22.3` / `-13.3 dBFS` (+32 dB) | `0.28` (`DEFAULT_CRAFT_VOLUME`) | `-30.9` / `-21.9 dBFS` |
| `Stings` (`audio/stings-boot.ts`) | `0.70` / `0.65` | `-28.1` / `-13.5 dBFS` (+25 dB) | `0.30` / `0.28` | `-35.5` / `-20.8 dBFS` |
| `Footsteps` (`footsteps/start.ts` standalone default) | `0.55` | `-45.8` / `-17.5 dBFS` | `0.30` (`DEFAULT_FOOTSTEP_VOLUME`) | `-51.1` / `-22.8 dBFS` |
| `Underground caves` (`underground-caves/boot.ts`) | `0.60`, ignored Mute/a11y | unmuted even when muted | `0.18` (`UNDERGROUND_CAVES_AUDIO_BASE_VOLUME`) + live `a11y`/`mute` | matches `soundscape` & respects Mute |

### Web Audio click/pop fixes (`apps/web/src/audio-compass/synth.ts`)
- **Landmark ping overtone tail:** Replaced flat `overGain.gain.value = 0.28` + hard `stop()` mid-tail with smooth `setValueAtTime(0.28, now)` -> `exponentialRampToValueAtTime(0.0001, now + durationS * 0.72)` before `stop()`.
- **Variometer LFO start/stop:** Starts `varioLfoDepth.gain` at `0` with `setTargetAtTime(..., 0.03)` and ramps to `0` (`tau = 0.02 s`) before stopping `varioLfo` (`now + 0.09`), removing modulation step clicks.

## Files changed (disjoint from all open PRs)
- `packages/audio/src/{weather/start,weather/public,fauna/player,fauna/index,fauna/public,craft/player,craft/public,footsteps/start,footsteps/public}.ts`
- `packages/audio/src/{mix-audit.test,weather/weather.test,fauna/fauna.test,footsteps/footsteps.test}.ts`
- `apps/web/src/{weather/boot,craft/audio,craft/audio.test,audio/stings-boot,underground-caves/boot,audio-compass/synth,audio-compass/audio-compass.test}.ts`

## Verification
- Targeted unit tests in `@arcward/audio` (`5/5` files, `43/43` tests) and `@arcward/web` (`5/5` files, `32/32` tests) pass.
- Full off-GPU `TURBO_FORCE=true pnpm check --strict --browser=none` passed before opening Draft PR; queued on `[chromium-slot]` for final browser verification.
