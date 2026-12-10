# 2026-12-10 — Wire Live M6 `builders-gate` AudioWorklet into `?flags=audio-director` (`12th` live worklet)

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-web-audio-director-builders-gate`

## What changed
Wires the freshly merged **24th procedural AudioWorklet (`packages/audio/src/builders-gate/`, `#3350`)** live into `apps/web/src/audio-director/` (`11 -> 12` live procedural AudioWorklets in `?flags=audio-director`; strictly inside `apps/web/src/audio-director/{types,boot,audio-director.test}.ts` + log; zero edits to `apps/web/src/flags/`, `packages/audio/`, `packages/core`, or `pnpm-lock.yaml`; zero new floating HUD pills; cold-boot-diet safe):

1. **Pure M6 Builders' Gate Sample & Status Mapping (`types.ts`):**
   - Added `AUDIO_DIRECTOR_BUILDERS_GATE_BASE_GAIN`, `AudioDirectorBuildersGateStatus`, `BuildBuildersGateInput`, `buildBuildersGateSample()`, and `resolveAudioDirectorBuildersGateStatus()`, exposing `buildersGate` on `AudioDirectorStatus` & `AudioDirectorController`.
   - Enforces strict physical honesty: pressurized spacecraft cabins (`craftMounted || cabinPressurized`) conduct orbital vacuum hush, harmonic choir, and rim launch rail resonance cleanly even at `airDensity === 0`, while unmounted exterior EVA in vacuum (`!cabinPressurized && airDensity <= 0.005`) yields `exteriorVacuumSilent === true` and `0` levels across every bus.
2. **Live Passive M6 Event Bridge & Harmonic Surges (`boot.ts`):**
   - Added `doc -> win`-deduplicated passive listeners for `arcward:craft-flight-envelope` (`#3410`) and `arcward:system-space-render` (`#3291`), driving `startBuildersGate` routed through `director.categoryInput('ambience')`.
   - Triggers `buildersGateHandle.triggerHarmonicSurge()` cleanly on orbital handoff transition and Builders' Gate close approach (`>= 0.65`, reduced amplitude under `reducedMotion`, muted-safe).
   - Synchronized across `a11ySub`, `setMuted`, `reducedMotion`, `pollWorldState`, `onRingChange` (full state & handle reset), and full `doc`/`win` listener + handle teardown in `stop()`, with graceful fallback on rejected `ready`.
3. **Unit Coverage (`audio-director.test.ts`):**
   - Pinned surface silence, pressurized orbital cabin hush/choir, unmounted EVA vacuum silence, `doc -> win` dedup, orbital/gate harmonic surges, ring-swap reset, full teardown, and rejected `ready` fallback.

## Measurements & Checks
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/audio-director/`: **3 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`audio-director.test.ts`, `bundle-diet.test.ts`): **2/2 files, 18/18 PASS (`1.13 s`)**
