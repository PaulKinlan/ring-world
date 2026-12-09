# 2026-12-09 — Web material-aware footsteps bridge for `?flags=audio-soundscape` (`#1172`, PR 2/2)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1172` (follows PR 1/2 `#1225`)

## What changed
- **`apps/web/src/audio/world-probe.ts`:**
  - Added `mapWorldgenMaterialToFootstep(matId, ids)` mapping `@arcward/worldgen` `MaterialId` (`water`, `sand`, `grass`, `rock`, `snow`, `foundation`) to `@arcward/audio` `FootstepMaterial`.
  - Extended `AcousticWorldQueries`, `WorldgenAcousticModule`, and `WorldAcousticProbe` with `surfaceMaterial: FootstepMaterial`.
  - Shallow wading (`centerWet && h <= centerWater.surfaceM + 0.45 && agl <= 2.4`) overrides ground material to `'water'`; `materialAt(ctx, ts0, s, u)` is queried strictly when near ground (`agl <= 4 m`) so airborne flight probes incur zero extra cost.
- **`apps/web/src/flags/audio-soundscape.ts`:**
  - Starts `startFootstepAudio(audioCtx, ...)` alongside `startSoundscapeAudio` on the first user gesture (additive: if footsteps fail to load, the main soundscape continues uninterrupted; both handles stop cleanly on `dispose()`).
  - Drives `advanceFootstepCadence` at 10 Hz from live grounded pose (`agl <= 2.6 m`, `submerged < 0.7`, `horizontalSpeedMps < 22 m/s`) and `probe.surfaceMaterial`, firing alternating left/right stride footsteps and touchdown landing impacts into `'arcward-footsteps'`.
  - Resets `footstepCadence` cleanly on `app.onRingChange` so ring switches never fire spurious landing thuds.
- **Tests:** Added unit regressions in `apps/web/src/audio/world-probe.test.ts` (material mapping, shallow wading override, airborne `materialAt` skip, real `@arcward/worldgen` `< 0.5 ms` poll benchmark) and `apps/web/src/flags/audio-soundscape.test.ts` (live grounded walking triggers + `dispose()` `{ type: 'stop' }`).

## Measurements & Verification
- `probeWorldAcoustics` against real `@arcward/worldgen` (`@arcward/perfkit` `measureBudget`): **`raw = 0.1200 ms`, `normalised = 0.1200 ms`** (`factor = 1.00`, budget `< 0.5 ms` per 10 Hz poll — **4.2× under budget**)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/web` `typecheck` & Biome lint (`0` issues): PASS
- `@arcward/web` Node Vitest (`world-probe.test.ts`, `audio-soundscape.test.ts`): **2/2 files, 10/10 tests PASS**
- `@arcward/web` Chromium isolated (`audio-soundscape.browser.test.ts`): **1/1 file, 1/1 test PASS**
