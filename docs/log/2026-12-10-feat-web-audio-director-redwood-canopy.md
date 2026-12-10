# 2026-12-10 — Live M3 `redwood-canopy` (19th Procedural AudioWorklet) in `?flags=audio-director`

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-web-audio-director-redwood-canopy`
- **Scope:** Strictly `apps/web/src/audio-director/{types.ts,boot.ts,audio-director.test.ts}` + this log file.

## What was built

Wired `@arcward/audio`'s 31st procedural AudioWorklet (`redwood-canopy`, `arcward-redwood-canopy`, landed in PR `#3876`) as the **19th live procedural AudioWorklet** inside `?flags=audio-director`:

1. **Pure forest acoustic mapping & Option B / vacuum honesty (`apps/web/src/audio-director/types.ts`):**
   - Added `AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN = 0.66`, `AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS = 18_000`, `AudioDirectorRedwoodCanopyStatus`, `resolveRedwoodCanopyMode` (`redwood-grove` / `cloud-canopy` / `mist-ravine` / `timber-ridge`), `buildRedwoodCanopySample`, and `resolveAudioDirectorRedwoodCanopyStatus`.
   - Enforces exact `0.0000` silence in airless vacuum (`<= 0.005`), on wrecked hulks, over O'Neill Option B glass skylight bays (including defaulted `oneill-banded-v1` omitted `bands` -> `3L+3W`), underwater, and smoothly rolls off above tree line, high AGL, and inside subterranean caves.

2. **Live lifecycle, triggers & reduced-motion sync (`apps/web/src/audio-director/boot.ts`):**
   - Lazily starts `startRedwoodCanopy` on `unlock()` routed into `director.categoryInput('ambience')` with graceful rejected-`ready` fallback.
   - Fires `triggerCanopyCall` on earned `'dawn'` blooms inside active groves and clock-rebase-safe 18 s cooldown-guarded `triggerNeedleDrip` on grove arrival/emergence.
   - Syncs on world polls, weather wind/storm updates, subterranean cave occlusion, `a11y-settings` mix/mute & `reducedMotion` (plus `prefers-reduced-motion` media query), `onRingChange` (`reset()`), and idempotent `stop()`.

## Verification
- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check apps/web/src/audio-director/`: 3 files, 0 issues
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`audio-director.test.ts` 22/22 + `bundle-diet.test.ts` 3/3): 2/2 files, 25/25 PASS
- `./node_modules/.bin/vite build apps/web`: PASS
