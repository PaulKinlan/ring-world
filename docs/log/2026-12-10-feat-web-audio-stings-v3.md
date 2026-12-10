# 2026-12-10 — Earned Stings v3: M5 Builder-Alloy Strike, M3 Deep Cavern / Undercroft & M6 Builders' Gate Stings

- **Author:** `[antigravity gemini-4-neon]` (`m2-audio` swarm builder)
- **Branch:** `antigravity/feat-web-audio-stings-v3`
- **Issue:** `Refs #178`

## What changed

1. **`apps/web/src/audio/moments.ts`**:
   - Added pure deterministic moment guards with backward-clock rebase and invalid-tracker safety:
     - `claimBuilderAlloyDiscoveryMoment(tracker, stratum, builderAlloyYield, nowMs)` (`ALLOY_STRIKE_COOLDOWN_MS = 8_000`) for rare M5 builder-alloy excavation strikes (`arcward:dig-salvage-yield`).
     - `claimDeepCavernMoment(tracker, enclosure, depthBelowM, caveKind)` (once-per-ring `deepCavernEarned`, firing at `enclosure >= 0.72 && depthBelowM >= 18` or Builders' Undercroft `caveKind === 'undercroft' && enclosure >= 0.45`).
     - `claimSystemSpaceGateMoment(tracker, active, plumeClimbPhase, gateApproach01, orbitalHandoffReady)` (once-per-ring `systemGateEarned`, aligned 1:1 with live `SystemSpaceRenderSnapshot`).
2. **`apps/web/src/audio/stings-boot.ts`**:
   - Wired passive `{ passive: true }` `WeakSet<Event>`-deduplicated `win + doc` listeners (with full `dispose()` teardown) for `arcward:dig-salvage-yield`, `arcward:underground-cave-acoustics`, `arcward:caves-hud` (ignoring dormant `active === false`), and `arcward:system-space-render`.
3. **`apps/web/src/audio/moments.test.ts`**:
   - Added unit coverage for all 3 Earned Stings v3 triggers, cooldown/once-per-ring/backward-clock/invalid-tracker guards.

## Verification

- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/biome check apps/web/src/audio/`: **14 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `@arcward/web` Node Vitest (`apps/web/src/audio/` + `bundle-diet.test.ts`): **5/5 files PASS**
- `./node_modules/.bin/vite build apps/web`: **PASS**
