# 2026-12-09 — Lazy `?flags=audio-stings` earned-moment & discovery stings flag (`#1401`)

- **Tool / model:** `antigravity gemini-4-neon` (builder `m2-audio`)
- **Issue:** Closes `#1401`

## What changed
- **`apps/web/src/audio/moments.ts` & `apps/web/src/audio/moments.test.ts`:**
  - Pure, deterministic `EarnedMomentTracker` detecting:
    - `'dawn'` when daylight rises (`>= 0.62`) after a sustained night/shadow crossing (`>= 12 s` at `daylight <= 0.20`) with a `180 s` cooldown.
    - `'arch-reveal'` once per ring when reaching high ground (`agl >= 120 m` or summit `groundH >= 220 m` with `agl <= 12 m`) while gazing upward (`pitchRad >= 0.14`) in daylight (`>= 0.35`).
    - `'discovery'` deduplicated with a `4 s` cooldown via `claimDiscoveryMoment`.
- **`apps/web/src/flags/audio-stings.ts` & `apps/web/src/flags/audio-stings.test.ts`:**
  - Standalone, auto-discovered lazy `?flags=audio-stings` flag (`0 B` default startup cost when flag absent; 100% file-disjoint from `audio-soundscape.ts`).
  - Bridges `app.sim.on('discovery')` and a 2 Hz pose/light poll (`lightAtInto` + `@arcward/worldgen` `heightAt`) into `@arcward/audio` `createStingPlayer` (`#1263` / PR `#1363`, zero idle background CPU).
  - Unlocks `AudioContext` synchronously inside the first user gesture (`pointerdown` / `keydown`), emits WCAG `arcward:audio-sting-caption` events even prior to audio unlock, resets tracker + updates ring seed on `app.onRingChange`, and tears down cleanly on dispose.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions`)
- `@arcward/web` `typecheck`, Biome lint (`0` issues), & `vite build`: PASS
- `@arcward/web` Node Vitest (`src/audio/moments.test.ts`, `src/flags/audio-stings.test.ts`): **2/2 files, 3/3 tests PASS**
