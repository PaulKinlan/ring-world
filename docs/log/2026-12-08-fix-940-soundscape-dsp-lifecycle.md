# Fix `CaveReverb` low-sample-rate infinite loop, `TptSvf` `NaN` poisoning, and `audio-soundscape` `onRingChange` reset (#940)

- **Tool / Model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
- **Date:** 2026-12-08
- **Issue:** #940
- **Branch:** `antigravity/fix-940-soundscape-dsp-lifecycle`

## What was found & fixed

Completed Part 2 of the `#778` audit across newly-merged `#178` soundscape code (`packages/audio/src/soundscape/**`, `packages/ui/src/panels/audio-captions/**`, `apps/web/src/flags/audio-soundscape.ts`):

1. **`packages/audio/src/soundscape/reverb.ts`**
   - Replaced the oscillating `while (!isCoprimeToPrior(...)) { cand = cand > 29 ? cand - 1 : cand + 1; }` loop (which hung infinitely on e.g. `new CaveReverb(375)` oscillating `30 <-> 29`, and allocated a 0-length `Float32Array(0)` when `sampleRate < 13`) with a bounded monotonic `pickCoprimeDelay()` search guaranteeing termination and `d >= 1` for every possible sample rate.
2. **`packages/audio/src/soundscape/dsp.ts`**
   - Guarded `TptSvf.set(cutoffHz, q, sampleRate)` against `NaN`/`Infinity` and `fc > sr * 0.45` using `clampFinite` (`minFc = Math.min(20, maxFc)`, `safeQ` in `[0.5, 40]`), and guarded `stepBand`/`stepLow` against non-finite input samples so `ic1`/`ic2` can never be poisoned to `NaN`.
3. **`apps/web/src/flags/audio-soundscape.ts`**
   - Subscribed to `app.onRingChange` so live ring hot-swaps reset `hasPrev`, `lastTimeS`, `hasSimTime`, `repairedMask`, `cachedSpec`/`cachedCtx`, and `cueTracker`, and cleaned up `offRing` + cached `RingContext` on dispose.
4. **`packages/ui/src/panels/audio-captions/**`**
   - Audited clean: zero `innerHTML`, safe `textContent` updates, `safeStorage` try/catch wrapper, clean `expireTimer` & `document` listener removal on `destroy()`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/audio` `typecheck` & `lint`: PASS
- `@arcward/audio` Node (`src/soundscape/`): PASS
- `@arcward/web` `typecheck` & `lint`: PASS
- `@arcward/web` Node (`src/flags/audio-soundscape.test.ts`) & Chromium (`src/flags/audio-soundscape.browser.test.ts`): PASS
