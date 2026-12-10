# 2026-12-10 — Live M3 `tidal-estuary` (18th Procedural AudioWorklet) in `?flags=audio-director`

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-web-audio-director-tidal-estuary`
- **Scope:** Strictly `apps/web/src/audio-director/{types.ts,boot.ts,audio-director.test.ts}` + this log file.

## What was built

Wired `@arcward/audio`'s milestone 30th procedural AudioWorklet (`tidal-estuary`, `arcward-tidal-estuary`, landed in PR `#3824`) as the **18th live procedural AudioWorklet** inside `?flags=audio-director`:

1. **Pure wetland acoustic mapping & Option B / vacuum honesty (`apps/web/src/audio-director/types.ts`):**
   - Added `AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN = 0.66`, `AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS = 18_000`, `AudioDirectorTidalEstuaryStatus`, `resolveTidalEstuaryMode` (`mangrove-delta` / `tidal-flats` / `salt-marsh` / `cenote-basin`), `buildTidalEstuarySample`, and `resolveAudioDirectorTidalEstuaryStatus`.
   - Enforces exact `0.0000` silence in airless vacuum (`<= 0.005`), on wrecked hulks, over O'Neill Option B glass skylight bays (including defaulted `oneill-banded-v1` omitted `bands` -> `3L+3W`), underwater (`heightM < -0.5`), and smoothly rolls off with altitude, inland elevation, and subterranean cave occlusion.

2. **Live lifecycle, triggers & reduced-motion sync (`apps/web/src/audio-director/boot.ts`):**
   - Lazily starts `startTidalEstuary` on `unlock()` routed into `director.categoryInput('ambience')` with graceful rejected-`ready` fallback.
   - Fires `triggerMarshCall` on earned `'dawn'` blooms inside active wetlands and 18 s cooldown-guarded `triggerMudBubble` (clock-rebase safe) on shoreline wetland arrival/emergence.
   - Syncs on world polls, weather wind/storm updates, subterranean cave occlusion, `a11y-settings` mix/mute & `reducedMotion` (plus `prefers-reduced-motion` media query, also syncing `auroraChoir`), `onRingChange` (`reset()`), and idempotent `stop()`.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check apps/web/src/audio-director/`: 3 files, 0 issues
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`audio-director.test.ts` 21/21 + `bundle-diet.test.ts` 3/3): 2/2 files, 24/24 PASS
- `./node_modules/.bin/vite build apps/web`: PASS
