# 2026-12-10 — Optional `AudioDirector` Category-Bus `destination` Routing for M5 Survival & M6 System-Space Audio

**Agent / Model:** `m2-audio` (`[antigravity gemini-4-neon]`)
**Branch:** `antigravity/feat-audio-m5-m6-bus-routing`

## What changed
Strictly inside `packages/audio/src/survival/{start,survival.test}.ts` and `packages/audio/src/system-space/{player,system-space.test}.ts` (zero WASM changes, zero edits to `packages/audio/src/index.ts`, `packages/core`, `apps/`, or `pnpm-lock.yaml`; 100% backwards-compatible):

1. **`packages/audio/src/survival/start.ts`:** Added optional `destination?: AudioNode | null` to `StartSurvivalAudioOptions`, routing `output.connect(opts.destination ?? ctx.destination)` so M5 survival audio can connect directly into `AudioDirector` category buses instead of bypassing to `ctx.destination`.
2. **`packages/audio/src/system-space/player.ts`:** Added optional `readonly destination?: AudioNode | null` to `CreateSystemSpaceAudioOptions`, routing `g.connect(opts.destination ?? c.destination)` so M6 system-space audio can connect directly into `AudioDirector` category buses.
3. **Tests:** Added regression tests in `survival.test.ts` and `system-space.test.ts` verifying custom bus connection without touching `ctx.destination`.

## Verification
- `./node_modules/.bin/biome check` (`4` files): **0 issues**
- `./node_modules/.bin/tsc -p packages/audio/tsconfig.json --noEmit`: **0 errors**
- `@arcward/audio` Node Vitest (`survival`, `system-space`, WASM parity): **4/4 files PASS**
