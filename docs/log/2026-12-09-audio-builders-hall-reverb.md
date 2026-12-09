# 2026-12-09 — Add Builders' Hall long metallic reverb space, `hallResonance` seqlock param, WCAG cue & workbench control (`Closes #1555`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1555` (`docs/design/25-audio.md` line 38)

## What changed
- **`packages/audio/src/soundscape/reverb.ts`** & **`reverb.test.ts`**:
  - Extended zero-allocation 4-channel Hadamard FDN `CaveReverb` with an additive `metallic = 0` (`[0, 1]`) space character across `prepareBlock`, `processSample`, and `processBlock`:
    - Lengthens RT60 smoothly into `3.2–5.2 s` (`HALL_MIN_RT60_S`..`HALL_MAX_RT60_S`) with per-line feedback strictly clamped `<= 0.996` (unconditionally stable exponential decay at all sample rates from `1 Hz` to `192 kHz`).
    - Preserves bright metallic reflections (`hallDamp = 0.84 + 0.12 * d`) and mixes a zero-allocation alternating-tap metallic sheen (`r0 - r1 + r2 - r3`) that collapses bit-identically under `mono: true`.
    - Zero additional heap memory (stays strictly `< 64 KB`).
- **`packages/audio/src/soundscape/{params,shared,voice,cues}.ts`** & **`{params,cues,worldbuilding}.test.ts`**:
  - Added `hallResonance: number` (`[0, 1]`, default `0`) to `SoundscapeParams`, stored in float32 slot `26` inside the existing `128 B` cache-line-aligned seqlock (`27` float32 slots = `116 B`, `SOUNDSCAPE_SNAPSHOT_BYTES === 128`, verified tear-free in the multi-threaded Worker seqlock fuzz test).
  - Coupled `hallResonance` into `computeSoundscapeTargets` and `SoundscapeVoice`: blends wet metallic hall reverb, gently shelters surface wind and hushes outdoor foliage/chorus without triggering wet stone cave drips, and updates `hallMetallic` per block (`prepareBlock` -> zero per-sample `pow()`).
  - Added `'builders-hall'` (`"Builders' hall resonance"`) to `SoundscapeCueKind` & `CUE_RULES` with indoor priority over open-air `'cliff-echo'`.
- **`packages/audio/workbench/{index.html,main.ts}`**:
  - Added a live **Builders' hall (metallic)** slider (`#hallres`) so all 5 acoustic spaces from `docs/design/25-audio.md` (open plain, canyon slapback, cave/tunnel, builders' hall metallic, underwater) can be auditioned interactively.

## Verification & Measurements
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now`)
- `biome check packages/audio`: PASS (`0` issues)
- `@arcward/audio`, `@arcward/ui`, and `@arcward/web` `typecheck`: PASS
- `@arcward/audio` Node Vitest (`src/soundscape`): **7/7 files, 33/33 tests PASS** (`958 ms`)
  - Full-load 128-frame stereo quantum (all M2 layers + Builders' Hall metallic reverb): **`0.0504 ms`** normalised vs `< 0.25 ms` budget (`5×` headroom)
  - Standard soundscape 128-frame stereo quantum: **`0.0319 ms`** normalised vs `< 0.25 ms` budget
- `@arcward/audio` workbench `vite build`: PASS (`98 ms`)
- `@arcward/audio` Chromium isolated (`src/soundscape/start.browser.test.ts`): **1/1 file, 2/2 tests PASS** (`3.08 s`)
