# 2026-12-08: fix #930 (`@arcward/audio` negative seqlock wraparound, SVF NaN/Nyquist guard, `readMotion` height, teardown cleanup)

- **Agent:** Antigravity (`hydrogen-l-tf-xhigh`)
- **Issue:** `#930` (filed while auditing `@arcward/audio` outside `soundscape/` and `@arcward/detmath`)
- **Files:**
  - `packages/audio/src/ambience/worklet.ts`
  - `packages/audio/src/ambience/voice.ts`
  - `packages/audio/src/wind-params.ts`
  - `packages/audio/src/lifecycle.ts` (shared `safeTeardownWorklet` + `nextUnderrunDelta`)
  - `packages/audio/src/start.ts`, `packages/audio/src/ambience/start.ts`
  - `packages/audio/src/ambience/worklet.test.ts`, `packages/audio/src/ambience/voice.test.ts`, `packages/audio/src/wind-params.test.ts`, `packages/audio/src/start.test.ts`

## Fixes

1. **`AmbienceProcessor` wrapped signed int32 seqlock (`ambience/worklet.ts:121`):** Changed `if (m.seq > 0)` to `if (m.seq !== 0)` so wrapped negative sequences (`-0x80000000 .. -2`, matching `worklet/wind.ts:94` and `#616`) continue updating `#heightM`, `#speedMps`, and `#hasLiveMotion`.
2. **`StereoSvf.set` non-finite & Nyquist bounds (`ambience/voice.ts:53-57`):** Clamped `minFc = Math.min(20, maxFc)` and guarded non-finite `cutoffHz` and `q` so `tan()` never receives `NaN` or exceeds `0.45 * sampleRate` at very low sample rates.
3. **`readMotion` height sanitization (`wind-params.ts:60`):** Guarded `out.heightM = Number.isFinite(h) ? h : 0`.
4. **Teardown isolation & `playbackStats` guards (`lifecycle.ts`, `start.ts`, `ambience/start.ts`):** Extracted shared `safeTeardownWorklet` (`try/catch` around `port.postMessage`, `port.close`, `node.disconnect`, and `output.disconnect`) and `nextUnderrunDelta` (clamping `>= 0` and ignoring non-finite `underrunEvents`).

## Verification

- `pnpm --filter @arcward/audio test` (`node` + `chromium-isolated`): **`15/15` files, `72/72` tests PASS** in `8.19 s` (AmbienceVoice 128-frame stereo median `0.00572 ms`; SoundscapeVoice `0.0336 ms`; `startAudio` `[audio] stats` `failedReads: 0, underruns: 0`).
- `pnpm -s turbo run typecheck --force`: **`25/25` packages PASS** (`3.241 s`).
- `pnpm -s biome check packages/audio/` (`46` files, `0` errors) and `node tools/check/src/cli.ts` (`repo checks passed: layers, imports, determinism, task files, wgsl`): **PASS**.
