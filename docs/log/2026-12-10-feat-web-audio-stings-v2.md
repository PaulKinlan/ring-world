# 2026-12-10 — Earned Stings v2 (`apps/web/src/audio/{moments,stings-boot,moments.test}.ts`)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-web-audio-stings-v2`

## What changed
Upgrades `?flags=audio-stings` strictly inside `apps/web/src/audio/{moments.ts,stings-boot.ts,moments.test.ts}` + log (zero edits to `apps/web/src/flags/audio-stings.ts`, `packages/audio/`, `packages/core`, or `pnpm-lock.yaml`; zero new floating HUD pills; cold-boot-diet safe):

1. **Multi-Generator Ground Elevation Fix (`stings-boot.ts`):**
   - Previously `stings-boot.ts` called `worldgenMod.heightAt(cachedWorldCtx, ...)` directly, ignoring non-`'ring-v1'` pluggable world generators when computing `groundH` and `aglM` for `arch-reveal` high-ground detection.
   - Now resolves `worldgenMod.getWorldGenerator(spec.generator)` whenever `spec.generator && spec.generator !== 'ring-v1'` and calls `customGen.heightAt(cachedWorldCtx, ts0, s, u)` across all `24+` built-in world generators (`sea-stacks-v1`, `limestone-cenotes-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`, etc.), preserving `'ring-v1'` fast-path unchanged.
2. **M4/M5/M6 Passive Cross-Feature Earned-Moment Stings (`moments.ts`, `stings-boot.ts`):**
   - Added pure, zero-DOM, clock-jump-safe guards in `moments.ts`: `claimBeaconDeployMoment`, `claimRelayRepairMoment`, `claimOrbitalHandoffMoment`, and `claimShelterWarmthMoment`.
   - Wired `{ passive: true }` `WeakSet<Event>` `doc -> win`-deduplicated listeners in `stings-boot.ts` for `arcward:gear-beacon-deployed` (`'waypoint-lock'`), `arcward:transit-relay-repaired` (`'discovery'`, once per station + 4 s cooldown), `arcward:craft-flight-envelope` (`'arch-reveal'` once per ring on `orbitalHandoffReady`), and `arcward:building-enclosure` (`'discovery'` once per ring on warm hearth arrival); cleanly reset on `onRingChange()` and detached in `dispose()`.
3. **Tests (`moments.test.ts`):**
   - Preserved all existing dawn/arch-reveal/discovery/clock-jump tests and added full coverage for M4/M5/M6 earned-moment guards.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/audio/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`src/audio/`, `src/skeleton/bundle-diet.test.ts`): **5/5 files, 23/23 PASS (`1.26 s`)**
