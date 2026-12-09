# 2026-12-08: audio-soundscape (#178) — PR 1/2 & PR 2/2

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Task:** `docs/tasks/audio-soundscape.md` (#178)
- **Branches / PRs:**
  - PR 1/2: `antigravity/feat-178-audio-soundscape-p1` (`packages/audio/**`, `Refs #178`, PR `#874`)
  - PR 2/2: `antigravity/feat-178-audio-soundscape-p2` (`packages/ui/src/panels/audio-captions/**`, `packages/ui/src/index.ts`, `packages/ui/src/mount.browser.test.ts`, `apps/web/src/flags/audio-soundscape*`, `Closes #178`, PR `#887`)

## What was implemented (PR 1/2 — `@arcward/audio`)

- `packages/audio/src/soundscape/dsp.ts`: Shared zero-allocation helpers (`clampFinite`, `clamp01`, `safeSampleRate`, `flushDenormal`, `writeConstantPowerPan`, `XorShift32`, `TptSvf`).
- `packages/audio/src/soundscape/params.ts`: `AUDIO_SOUNDSCAPE_FLAG = 'audio-soundscape'`, `SoundscapeParams` extending `AmbienceParams` (`rimProximity`, `rimPan`, `highAltitude`, `enclosure`, `caveDepth`, `dripActivity`, `daylight`, `rimGain`, `caveGain`), `sanitizeSoundscapeParams`, `mergeSoundscapeParams`, pure `computeRimWallProximity` / `computeRimWallPan` / `computeHighAltitudeFactor`, and `computeSoundscapeTargets`.
- `packages/audio/src/soundscape/shared.ts`: Cache-line aligned 128-byte seqlock buffer (`SOUNDSCAPE_SNAPSHOT_BYTES = 128`) using ARM64 release-acquire `Atomics.add` / `Atomics.or` and signed int32 `-1 -> 2` wraparound handling (`params.test.ts` verified with concurrent `node:worker_threads`).
- `packages/audio/src/soundscape/reverb.ts`: `CaveReverb` pre-allocating one contiguous `Float32Array` `< 64 KB` (`35,344` bytes at `48 kHz`) with 4 mutually coprime delays (`<= 80 ms`), 4x4 Hadamard feedback mixing, Schroeder RT60 (`0.35 s .. 2.4 s`), one-pole stone/air damping, denormal flushing, and mono fold-down.
- `packages/audio/src/soundscape/voice.ts`: `SoundscapeVoice` composing `AmbienceVoice` with dual-SVF `55–180 Hz` rim-wall shear steered by `rimPan`, upper-slab `1.8–4.8 kHz` thin-air hiss fading to `0` at `>= airThicknessM` or `airDensity <= 0`, fixed 4-slot procedural water-drip grain pool, `CaveReverb` send, passive shadow-edge hush LP (`daylight: 1 -> 0` strictly relaxes daytime warmth without pressure-front roar per `docs/design/25-audio.md`), and exact sample-for-sample `mono` collapse.
- `packages/audio/src/soundscape/cues.ts`: Pure hysteresis-debounced directional cue tracker (`SOUNDSCAPE_CUE_COOLDOWN_MS = 2500`, `left` / `center` / `right`), unaffected by audio mute / trim levels so captions remain accessible (`docs/design/30-accessibility.md`).
- `packages/audio/src/soundscape/{protocol,worklet,start}.ts`, `packages/audio/src/index.ts`, `packages/audio/workbench/{index.html,main.ts}`: `'arcward-soundscape'` `AudioWorkletProcessor`, `startSoundscapeAudio` lifecycle with idempotent `#820`-pattern error/stop teardown, additive `@arcward/audio` re-exports, and workbench sliders/cue preview.

## Measurements (PR 1/2)

- `SoundscapeVoice.render` 128-frame stereo quantum at `48 kHz` (`voice.test.ts` micro-benchmark, budget `< 0.25 ms`, CI guard `10x = 2.5 ms`): **`0.0339 ms` median** (`0.0324–0.0374 ms` across runs).
- `CaveReverb` memory footprint (`reverb.test.ts`, budget `< 64 KB`): **`<= 61,440 bytes`** across `44.1 / 48 / 96 / 192 kHz` (`35,344 bytes` at `48 kHz`, max delay `<= 80 ms`).
- `pnpm --filter @arcward/audio test` (`node` + `chromium-isolated`): **`14/14` files, `68/68` tests PASS** in `6.72 s` (`soundscape/{params,reverb,voice,cues,start}.test.ts` + `soundscape/start.browser.test.ts` testing `SharedArrayBuffer` & `postMessage` fallback).
- `VITE_SOAK_S=10 pnpm --filter @arcward/audio soak`: **`3/3` files (`wind`, `soundscape`, `ambience`) PASS** in `11.31 s` — `[soundscape soak]` `48 kHz`, `blocks: 3752`, `viewReads: 938`, `failedViewReads: 0`, `paramReads: 938`, `failedParamReads: 0`, `sharedView: true`, `sharedParams: true`, `underruns: 0`.
- `pnpm -s turbo run typecheck --force`: **`25/25` packages PASS**.
- `pnpm --filter @arcward/web build`: **`391` modules built** cleanly in `407 ms` (`worklet-7empAn-j.js` `23.86 kB`).
- `pnpm -s biome check .` and `node tools/check/src/cli.ts`: **PASS** (`0` errors, `0` warnings).

## What was implemented (PR 2/2 — `@arcward/ui` + `@arcward/web`)

- `packages/ui/src/panels/audio-captions/captions.ts`: Defines `AUDIO_SOUNDSCAPE_CUE_EVENT = 'arcward:audio-soundscape-cue'`, `AUDIO_CAPTIONS_STORAGE_KEY = 'arcward.ui.audioCaptions'`, `CAPTION_TTL_MS = 3500`, `MAX_CAPTIONS = 2`, directional formatting (`left` -> `‹ LEFT`, `center` -> `• AHEAD`, `right` -> `› RIGHT`), and pure `upsertCaption` / `pruneCaptions` helpers.
- `packages/ui/src/panels/audio-captions/panel.ts`: Registers the `audio-captions` UI panel (`area: 'bottom-left'`, `order: 56`, fixed-width out-of-flow bottom-center container `width: min(28em, calc(100dvw - 32px))`), hidden via `:empty { display: none; }` unless enabled (`?flags=audio-soundscape`), with `role="status"`, `aria-live="polite"`, `aria-atomic="false"`, two pre-allocated pill slots (`${slot.chevron} ${slot.tag} `), `>= 4.5:1` adaptive scrim styling on `.aw-ui .aw-panel.aw-p-audio-captions .aw-cap-toggle[aria-pressed="true"]`, `api.storage` toggle persistence, `blur()` on pointer click, and `@media (prefers-reduced-motion: reduce)` + `@media (forced-colors: active)` support.
- `packages/ui/src/index.ts` & `packages/ui/src/mount.browser.test.ts`: Re-exports `AUDIO_SOUNDSCAPE_CUE_EVENT` and caption event types/helpers from `@arcward/ui` and adds `'audio-captions'` to the expected `discoverPanels()` panel ID list in `mount.browser.test.ts`.
- `apps/web/src/flags/audio-soundscape.ts` & `{.test.ts,.browser.test.ts}`: Lazy-loaded `?flags=audio-soundscape` feature flag binding `startSoundscapeAudio` strictly on first user gesture (`pointerdown` / `keydown`) while continuously mapping `ringWidthM`, `ringRadiusM`, `readCurrentView()?.timeS`, and position/altitude state (`computeRimWallProximity`, `computeRimWallPan`, `computeHighAltitudeFactor`) into snapshots and `arcward:audio-soundscape-cue` events (keeping captions active pre-gesture and when audio is muted).

## Measurements (PR 2/2 — `080472f`)

- `pnpm --filter @arcward/ui test` (`node` + `chromium-isolated`): **`37/37` files, `215/215` tests PASS** in `4.41 s` — `[audio-captions bench]` DOM cue update median **`0.0050 ms`** (budget `< 0.20 ms`), `ui panel audio-captions: 0.0001 ms per frame`.
- `pnpm --filter @arcward/web exec vitest run --project node`: **`38/38` files, `224/224` tests PASS** in `10.54 s` (including `src/flags/audio-soundscape.test.ts`, `2/2` in `654 ms`).
- `pnpm --filter @arcward/web exec vitest run --project "chromium-isolated" src/flags/audio-soundscape.browser.test.ts`: **`1/1` PASS** (`160 ms`).
- `pnpm -s biome check .` (`1326` files, `0` errors, 1 pre-existing warning in `packages/noise/workbench/index.html`), `pnpm -s turbo run typecheck --force` (`25/25` packages PASS in `2.46 s`), `node tools/check/src/cli.ts`: **PASS** (`repo checks passed: layers, imports, determinism, task files, wgsl`).
- Live Cloudflare Worker Preview (`https://ff128446-arcward.kinlan-test.workers.dev`, `080472f`): `default-off` (`childCount: 0`, `display: "none"`, `coi: true`, `errors: []`); `?flags=audio-soundscape` across `rim-wall`, `high-altitude` (`• AHEAD Thin high-altitude air (ahead or ambient)`), and `shadow-edge` (`status: 200`, `coi: true`, `canvases: 2`, `Captions: On`, `ariaPressed: "true"`, `errors: []`).
