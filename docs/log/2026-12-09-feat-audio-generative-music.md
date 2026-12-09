# 2026-12-09 — Generative Ring-Seeded Ambient Music Layer (`packages/audio/src/music`, Choice A1(b))

- **Author:** `[antigravity gemini-4-neon]` (swarm worker `m2-audio`)
- **Branch:** `antigravity/feat-audio-generative-music`
- **Design reference:** `docs/design/25-audio.md` (Choice `A1(b)`: rare earned-moment blooms + generative ring-seeded ambient layer that dissolves back into wind; `docs/design/30-accessibility.md` mono fold-down & WCAG captions).

## What was done

1. **Ring-Seeded Musical DNA (`packages/audio/src/music/types.ts`):**
   - Added `musicProfileFromRing(input)` deriving deterministic, distinct harmonic modes, tonic roots, warm lowpass brightness, pad shimmer, analog drift, decay tails, and 4-note signature motifs from `RingSpec` traits (`seed`, `starClass`, `ringClass`/`radiusM`, `age`).
   - Star-class character mapping: `red` -> warm low `dorian`, `orange` -> amber `pentatonic`, `yellow` -> sunlit `lydian`, `white` -> vaulted `open-fifth`, `binary` -> high-shimmer `lydian`; larger ring radii deepen register and extend dissolve tails (`4.5 s` on Bishop -> `9.5 s` on Great Ring).
   - Defined 5 earned bloom kinds (`dawn`, `overlook`, `arch-rise`, `eclipse`, `horizon`), `AmbientMusicParams` (`gain`, `daylight`, `eclipse`, `windIntensity`, `enclosure`, `duck`, `mono`), `sanitizeAmbientMusicParams`, `sanitizeMusicProfile`, and WCAG `formatMusicCaption`.

2. **Zero-Allocation Procedural Pad & Sparse Motif Synth (`packages/audio/src/music/voice.ts`):**
   - Built `AmbientMusicVoice` (6 detuned warm harmonic pad partials + 8 sparse motif felt-bell voices + 1-pole stereo warm lowpass + slow breath/age-drift LFOs + 120 ms control slews).
   - Remains strictly silent (`isActive === false`, zero output) when idle, blooms smoothly from 0 on earned moments (`triggerBloom`), adapts brightness and harmonic shimmer to `daylight`/`eclipse`/`enclosure`, dissolves naturally back into wind (`windIntensity` + external sidechain `duck`), and enforces `flushDenormal()`, `tanh` peak ceiling (`<= 0.52`), and bit-exact `mono` fold-down.
   - Added offline deterministic `renderMusicBloomToBuffers()` helper.

3. **AudioWorklet & Host Controller (`packages/audio/src/music/{worklet,start,public}.ts`, `packages/audio/src/index.ts`):**
   - Registered `arcward-music` `AudioWorkletProcessor` with full nullish-option, corrupt-message, closed-port `stats`, multi-channel copy, and `stop` guards.
   - Built `createAmbientMusicController(ctx?, opts?)` supporting both caller-supplied shared `AudioContext` (ready for a unified audio bus; never closes caller contexts on `stop()`) and lazy gesture-unlocked creation, with AudioWorklet playback, `AudioBufferSourceNode` fallback, bloom cooldown, `onCaption` WCAG hooks, and idempotent `stop()`.
   - Updated generated `packages/audio/src/index.ts` via `node tools/check/src/exports-cli.ts --write --mode public --pkg packages/audio`.

4. **Workbench Wiring & Tests (`packages/audio/workbench/{index.html,main.ts}`, `packages/audio/src/workbench.test.ts`, `packages/audio/src/music/music.test.ts`):**
   - Added `M2+ Generative Ring Music (A1b)` controls & bloom buttons to the audio workbench (`zero innerHTML`) and registered `music: 'createAmbientMusicController'` in `workbench.test.ts`.
   - Added comprehensive determinism, bloom-and-dissolve lifecycle, wind/duck/mono/caption, adversarial NaN/Infinity/nullish guard, `arcward-music` worklet guard, controller lifecycle, and Rule-9 CPU budget tests (`music.test.ts`).

## Verification

- `node tools/check/src/cli.ts`: **PASS** (all 13 checks incl. `exports`).
- `biome check` across all 9 touched/added TS files: **PASS** (`0` issues).
- `tsc --noEmit -p packages/audio/tsconfig.json`: **PASS** (`0` errors).
- `packages/audio` Node Vitest (`src/music/music.test.ts`, `src/workbench.test.ts`, `src/worklets.test.ts`): **3/3 files, 16/16 tests PASS** (`1.04 s`).
- **Measured CPU budget (`measureBudget`):** `AmbientMusicVoice` 128-frame active bloom block = **`0.03700 ms`** normalised (`raw = 0.03700 ms`, `factor = 1.00`, budget `<= 0.25 ms` — `6.7×` headroom).
