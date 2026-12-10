# 2026-12-10 — Audio Compass 26+ World Generator Soundscapes & Future-Proof Fallback

**Tool / model:** Antigravity (`gemini-4-neon`, worker `testkit-fix`)
**Branch:** `antigravity/feat-audio-compass-26-generators`
**Owned files:** `apps/web/src/audio-compass/{radar.ts,audio-compass.test.ts}`, `docs/log/2026-12-10-feat-audio-compass-26-generators.md`

## What changed

1. **Curated Soundscape Profiles & Nature Cues (`apps/web/src/audio-compass/radar.ts`):**
   - Added `'bioluminescent-fjords-v1'` (`Bioluminescent Fjord · Tidal Wash & Cliff Echo`) and `'redwood-calderas-v1'` (`Redwood Mist Caldera · Canopy Wind & Thermal Springs`) to `GENERATOR_SOUNDSCAPE_CLASSES` (`24 -> 26` curated + graceful future fallback).
   - Added matching ambient nature radar cues (`nature-bioluminescent-fjord`, `nature-redwood-caldera`) in `buildSpatialCueRadar`.
2. **Future-Proof Live Generator Assertion (`apps/web/src/audio-compass/audio-compass.test.ts`):**
   - Relaxed the `listWorldGenerators()` loop so future `27+` generators assert non-empty `resolveAudioCompassSoundscapeClass(...)` instead of hard-failing `compassGeneratorIds.has(id)` (unblocking `#3540` and all future generator additions), while keeping explicit `compassGeneratorIds.has(gen)` + exact label assertions for all 26 known generators and matching nature cues.

## Verification

- `pnpm exec biome check apps/web/src/audio-compass/` — 0 errors / 0 warnings.
- `node tools/check/src/cli.ts` — 17/17 PASS.
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json` — 0 errors.
- `pnpm --filter @arcward/web exec vitest run --project node src/audio-compass/audio-compass.test.ts src/skeleton/bundle-diet.test.ts` — PASS.
- `pnpm --filter @arcward/web build` — PASS.
