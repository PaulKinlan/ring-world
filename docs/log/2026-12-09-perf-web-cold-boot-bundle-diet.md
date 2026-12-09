# 2026-12-09 — Cold-Boot Bundle Diet (`apps/web` bare `/` eager preload `-83.1%` raw / `-81.9%` gzip)

- **Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
- **Branch:** `antigravity/perf-web-cold-boot-bundle-diet`
- **Track:** Concept Sweep Lens 3 #3 (cold-boot startup & main-thread JS diet)

## What changed

Profiled `vite build apps/web` against `origin/main` and discovered that bare `/` (`apps/web/dist/index.html`) eagerly preloaded **`1,620.04 kB` raw (`535.52 kB` gzip)** across `22` chunks on the main thread before first paint, primarily due to four tiny static constant imports inside eagerly-globbed `apps/web/src/flags/*.ts` (and `explore-api.ts`) plus six heavy flag runtimes inlined directly inside `src/flags/*.ts`:

1. **Eliminated eager `@arcward/ui` pull (`~500 kB` raw / `~140 kB` gzip + Vite `[INEFFECTIVE_DYNAMIC_IMPORT]`):**
   - `apps/web/src/flags/a11y-settings.ts`: replaced `import { A11Y_SETTINGS_FLAG } from '@arcward/ui'` with inlined `export const A11Y_SETTINGS_FLAG = 'a11y-settings'` so all 39 `@arcward/ui` panels split into their own lazy chunk.
2. **Eliminated eager `@arcward/sim` (`203.35 kB`) + `@arcward/worldgen` (`552.82 kB`) pull (`756.17 kB` raw / `278.28 kB` gzip):**
   - `apps/web/src/flags/ui-onboarding-and-privacy.ts`: replaced static value imports of `MIN_SPEED_LOG10`, `MAX_SPEED_LOG10`, and `NOTCHES_PER_DECADE` from `@arcward/sim` with exact constants (`UI_MIN_SPEED_LOG10 = 0`, `UI_MAX_SPEED_LOG10 = 6`, `UI_NOTCHES_PER_DECADE = 4`).
   - `apps/web/src/integration/explore-api.ts`: replaced static value import of `DEFAULT_FOV_RAD` from `@arcward/sim` with `EXPLORE_DEFAULT_FOV_RAD = 2 * Math.atan(Math.tan((80 * Math.PI) / 360) * (9 / 16))`.
3. **Eliminated eager `ecology/render-bridge.ts` pull (`10.2 kB` src):**
   - `apps/web/src/flags/ecology.ts`: inlined `const ECOLOGY_PORT_FLAG = '__arcwardEcologyPort'` matching `flags/fauna.ts`, `flags/weather.ts`, and `flags/terminator-weather.ts`.
4. **Code-split 6 heavy flag runtimes out of `wire-*.js` with Safari-safe synchronous gesture unlock & event buffering:**
   - Added `apps/web/src/audio/gesture-unlock.ts` so `new AudioContext()` + `resume()` still execute synchronously inside the user's `pointerdown`/`keydown` activation turn while lazy boot chunks load.
   - Split runtime code into lazy chunks while preserving all exported pure helpers in separate tree-shakeable modules (zero `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings):
     - `flags/audio-ambience.ts` -> `audio/ambience-boot.ts` + `audio/slab.ts`
     - `flags/audio-soundscape.ts` -> `audio/soundscape-boot.ts` + `audio/soundscape-params.ts` (synchronous `sim.on` / `onRingChange` buffering so zero events drop during chunk fetch)
     - `flags/audio-stings.ts` -> `audio/stings-boot.ts` (synchronous `discovery` / `view` / `onRingChange` buffering)
     - `flags/underground-caves.ts` -> `underground-caves/boot.ts` + `underground-caves/acoustics.ts`
     - `flags/worldgen-notable-features.ts` -> `worldgen-notable-features/boot.ts` + `worldgen-notable-features/layout.ts`
     - `flags/crash-replay.ts` -> `crash-replay/boot.ts`
5. **Permanent regression guard (`apps/web/src/skeleton/bundle-diet.test.ts`):**
   - Pins exact `===` equality of all inlined constants against `@arcward/ui`, `@arcward/sim`, and `ecology/render-bridge.ts`.
   - Scans every non-test `apps/web/src/flags/*.ts` file and `apps/web/src/integration/explore-api.ts` to forbid static value imports from `@arcward/audio`, `@arcward/render`, `@arcward/sim`, `@arcward/terrain`, `@arcward/ui`, and `@arcward/worldgen`.
   - Verifies synchronous `AudioContext` unlock, ownership transfer, and unclaimed disposal in `createAudioGestureUnlock`.

## Measurements (`vite build apps/web`, bare `/` `dist/index.html` script + `modulepreload` chunks)

Measured by summing exact raw byte length and `zlib.gzipSync()` size of every `<script src="/assets/*.js">` and `<link rel="modulepreload" href="/assets/*.js">` referenced in `apps/web/dist/index.html`:

| Metric | Baseline (`origin/main`) | After Cold-Boot Diet | Delta |
| --- | ---: | ---: | ---: |
| Total bare `/` eager JS (raw) | `1,620.04 kB` | `274.03 kB` | **`-1,346.01 kB` (`-83.1%`)** |
| Total bare `/` eager JS (gzip) | `535.52 kB` | `96.69 kB` | **`-438.83 kB` (`-81.9%`)** |
| Eager preload chunk count | `22` | `19` | `-3` |
| `wire-*.js` chunk (raw) | `707.87 kB` | `127.04 kB` | **`-580.83 kB` (`-82.1%`)** |
| `wire-*.js` chunk (gzip) | `197.46 kB` | `40.41 kB` | **`-157.05 kB` (`-79.5%`)** |
| Eager `@arcward/worldgen` preload | `552.82 kB` (`210.99 kB` gz) | `0 kB` (lazy) | `-552.82 kB` |
| Eager `@arcward/sim` preload | `203.35 kB` (`67.29 kB` gz) | `0 kB` (lazy) | `-203.35 kB` |
| Vite `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings | `1` (`packages/ui/src/index.ts`) | `0` | `-1` |

## Checks Run

- `node tools/check/src/cli.ts`: PASS (14/14 repo checks)
- `./node_modules/.bin/biome check` on all 25 modified/added files: PASS (0 issues)
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit`: PASS (0 errors)
- `./node_modules/.bin/tsc -p apps/web/tsconfig.node.json --noEmit`: PASS (0 errors)
- `./node_modules/.bin/vite build apps/web`: PASS (`0` ineffective-dynamic-import warnings, `274.03 kB` raw / `96.69 kB` gzip bare `/` preload)
- `./node_modules/.bin/vitest run --root apps/web --project node src/skeleton/ src/flags/ src/audio/ src/integration/ src/flag-hub/`: PASS (`52/52` files, `243/243` tests)
