# 2026-12-10 — Wire Live M4 `maglev-transit` AudioWorklet into `?flags=audio-director` (`13th` live worklet)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-web-audio-director-maglev-transit`

## What changed
Wires the freshly merged **25th procedural AudioWorklet (`packages/audio/src/maglev-transit/`, `#3455`)** live into `apps/web/src/audio-director/` (`12 -> 13` live procedural AudioWorklets in `?flags=audio-director`; strictly inside `apps/web/src/audio-director/{types,boot,audio-director.test}.ts` + log; zero edits to `apps/web/src/flags/`, `packages/audio/`, `packages/core`, or `pnpm-lock.yaml`; zero new floating HUD pills; cold-boot-diet safe):

1. **Pure M4 Maglev Transit Sample & Status Mapping (`types.ts`):**
   - Added `AUDIO_DIRECTOR_MAGLEV_BASE_GAIN`, `AudioDirectorMaglevStatus`, `BuildTransitMaglevInput`, `buildTransitMaglevSample()`, and `resolveAudioDirectorMaglevStatus()`, exposing `maglev` on `AudioDirectorStatus` & `AudioDirectorController`.
   - Preserves pressurized cabin coil hum & braking whine on airless worlds while strictly zeroing exterior rim wind shear in vacuum (`airDensity <= 0.005`).
2. **Live Passive M4 Transit Event Bridge & Station Detents (`boot.ts`):**
   - Added `doc -> win`-deduplicated passive listeners aligned 1:1 with live `arcward:transit-ride` (`TransitRidePanelDetail.ride`: `phase`, `speedKms`, `progress`, `rimWeightless`) and `arcward:transit-relay-repaired` (`status`/`stage`, ignoring `'damaged'`), driving `startTransitMaglev` routed through `director.categoryInput('craft')`.
   - Triggers muted/reducedMotion-safe `maglevHandle.triggerStationDetent()` on station `'arrived'` transition and `'online'` relay repair; full `onRingChange` reset, `stop()` listener/handle teardown, and graceful rejected-`ready` fallback.
3. **Unit Coverage (`audio-director.test.ts`):**
   - Pinned idle zero-speed silence, vacuum pressurized rim-wall honesty (`rimWindShear === 0`), `doc -> win` dedup, tube cruise, rim braking, station arrival & relay online detents (ignoring `'damaged'`), ring-swap reset, full teardown, and rejected-`ready` fallback.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **3 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`audio-director.test.ts`, `bundle-diet.test.ts`): **2/2 files, 19/19 PASS (`3.02 s`)**
