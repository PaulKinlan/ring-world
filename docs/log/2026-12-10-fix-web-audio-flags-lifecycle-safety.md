# 2026-12-10 — Audio Feature Flag Lifecycle Hardening (`apps/web/src/flags/{audio-ambience,audio-soundscape,audio-stings,audio-director,sound-mixer}.ts`)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/fix-web-audio-flags-lifecycle-safety`
- **Scope (`7` files, `5 M` + `2 A`):**
  - `apps/web/src/flags/audio-ambience.ts`
  - `apps/web/src/flags/audio-soundscape.ts`
  - `apps/web/src/flags/audio-stings.ts`
  - `apps/web/src/flags/audio-director.ts`
  - `apps/web/src/flags/sound-mixer.ts`
  - `apps/web/src/flags/audio-flags-safety.test.ts` (new)
  - `docs/log/2026-12-10-fix-web-audio-flags-lifecycle-safety.md`

## What changed

- Guarded `globalThis.AudioContext` constructor type check (`typeof === 'function'`) in `audio-ambience.ts`.
- Guarded nullish sim event payloads (`!m`) in `audio-soundscape.ts` and `audio-stings.ts`.
- Isolated every cleanup hook (`offRing`, `offDiscovery`, `offView`, `offRepairs`, `active?.dispose()`, `gesture.dispose()`, `ctrl?.stop()`, `win.addEventListener`/`removeEventListener`) and `obs.error(...)` calls in `try/catch` across all 5 audio flags, with idempotent `stopped` guards and zero cold-boot bundle regressions.
- Added `apps/web/src/flags/audio-flags-safety.test.ts` verifying teardown isolation and nullish message safety.

## Verification

- `./node_modules/.bin/biome check apps/web/src/flags/audio-ambience.ts apps/web/src/flags/audio-soundscape.ts apps/web/src/flags/audio-stings.ts apps/web/src/flags/audio-director.ts apps/web/src/flags/sound-mixer.ts apps/web/src/flags/audio-flags-safety.test.ts`: **6 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/vitest run --root apps/web --project node src/flags/audio-ambience.test.ts src/flags/audio-soundscape.test.ts src/flags/audio-stings.test.ts src/flags/audio-flags-safety.test.ts src/skeleton/bundle-diet.test.ts`: **5/5 files, 22/22 PASS (1.06 s)**
- `./node_modules/.bin/vite build apps/web`: **PASS (2,186 modules, 1.27 s)**
