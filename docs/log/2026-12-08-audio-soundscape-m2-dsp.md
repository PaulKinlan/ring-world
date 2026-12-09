# 2026-12-08 — M2 Soundscape DSP Hardening & Living-World Acoustics (`#1131`, `#1132` PR 1/2)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-1131-1132-audio-soundscape-dsp`
**Issues:** `Refs #1131`, `Refs #1132`

## What was done

1. **DSP bugfixes & zero-click hardening (`#1131`):**
   - `packages/audio/src/soundscape/reverb.ts`: Cached `#lastCaveDepth` / `#lastSlapback` inside `CaveReverb.#updateDecayTargets` + added `prepareBlock()` so RT60 decay powers (`4 × 10 ** (...)`) are computed only on parameter changes instead of every sample (`192,000/s` -> `0/s` steady state). Replaced broken `outL !== 0` bypass check with `CaveReverb.isActive`, resetting delay lines cleanly once wet mix finishes fading below `1e-6` so FDN does not leak active CPU forever after leaving a cave and never carries stale tail energy on re-entry.
   - `packages/audio/src/soundscape/voice.ts`: Sample-smoothed `dripTrim` with `#sampleSmooth` to eliminate step-click discontinuities on `caveGain` / `submerged` / `airDensity` transitions; flushed near-zero smoothed gains cleanly and reset inactive SVF states when layers fall silent.
   - `packages/audio/src/soundscape/{protocol,worklet,start}.ts`: Added `setMotion(heightM, speedMps)` on `SoundscapeAudioHandle` and `initialHeightM`/`initialSpeedMps` on `StartSoundscapeOptions` so `view === null` callers (such as `apps/web/src/flags/audio-soundscape.ts`) can stream true listener altitude and speed without squaring `airDensityScale` (fixing the `-26 dB` high-altitude hiss & rim-shear suppression in PR 2/2).

2. **M2 living-world & spatial acoustic layers (`#1132` PR 1/2):**
   - Extended `SoundscapeParams` and the existing 128-byte cache-line-aligned seqlock snapshot (`SOUNDSCAPE_SNAPSHOT_BYTES = 128`, 26 of 30 float32 slots, zero memory growth) with additive fields:
     - `foliageRustle` (`[0, 1]`): stereo-decorrelated canopy/grass rustle (`1.45–3.55 kHz`) modulated by wind and flutter LFOs.
     - `biomeChorus` (`[0, 1]`): pre-allocated 4-slot procedural living-world FM micro-chirp grain pool (`2.15–4.6 kHz`, raised-cosine click-free attack, constant-power stereo panned, quieting gently across shadow-edge/night transitions with zero roar).
     - `waterfallProximity` (`[0, 1]`) & `waterfallPan` (`[-1, 1]`): dual-band roaring cascade (`135 Hz` plunge rumble + `1.18/1.36 kHz` spray) panned toward nearby waterfalls/cascades.
     - `cliffEcho` (`[0, 1]`): open-air canyon/cliff-face slapback reflection reusing the pre-allocated `< 64 KB` `CaveReverb` delay pool with crisper RT60 (`0.22–0.52 s`) and brighter rock reflections.
     - `craftAirspeed` (`[0, 1]`) + `computeCraftAirspeedFactor(speedMps)`: aerodynamic laminar slipstream (`420–1600 Hz` + `115 Hz` airframe pressure) above `28 m/s`, dropping cleanly to exact `0` at/above `airThicknessM` or in vacuum.
     - `biomeGain` (`[0, 2]`): independent living-world accessibility trim (`docs/design/30-accessibility.md`).
   - Added hysteresis-debounced directional captions cues in `packages/audio/src/soundscape/cues.ts`: `'waterfall-roar'` (panned), `'biome-chorus'`, `'cliff-echo'` (deferring to `'cave-reverb'` inside caves), and `'craft-slipstream'`.
   - Added interactive controls in `packages/audio/workbench/{index.html,main.ts}`.

## Measurements & Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/audio typecheck`: PASS
- `pnpm --filter @arcward/audio lint`: PASS (`63 files`, 0 warnings/errors)
- `pnpm --filter @arcward/web typecheck`: PASS
- `pnpm --filter @arcward/audio test` (`node` + `chromium-isolated`): **21/21 files, 111/111 tests PASS** (10.98 s)
- **CPU budget (`@arcward/perfkit` `measureBudget`, 128-frame stereo quantum @ 48 kHz, budget `< 0.25 ms`):**
  - Base soundscape (`voice.test.ts`): `0.0345 ms` median
  - Full-load all M2 living-world layers active (`worldbuilding.test.ts`): `0.0519 ms` raw / `0.0511 ms` normalised (Node standalone); `0.0260 ms` normalised under full parallel run (~5×–10× under `0.25 ms` budget)
- **Memory footprint:** `CaveReverb` unchanged (`< 64 KB`, `<= 61,440 bytes`), `SOUNDSCAPE_SNAPSHOT_BYTES` unchanged (`128 bytes`).
- **File disjointness:** 100% disjoint from open PR `#1077` (`packages/audio/src/soundscape/voice.test.ts` untouched) and `#1080`.
