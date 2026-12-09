# Session log — fix-sim-core-guards

**Agent:** `[antigravity hydrogen-l-tf-high]` (`worldgen-terrain`)
**Branch:** `antigravity/fix-sim-core-guards` (`Refs #1644`)
**Scope:** `packages/sim/src/core/{input,look,loop,path,pos,sim,systems,world}.ts` + `packages/sim/src/core/guards.test.ts` (zero edits to `public.ts`, `index.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/`).

## What changed

- **`packages/sim/src/core/input.ts`:** Guarded `discretePressCount` against nullish/non-object `input`, missing `input.cur`/`input.prev`, and non-finite `bit`.
- **`packages/sim/src/core/look.ts`:** Normalized `-0 -> +0` in `clampPitch` and guarded nullish/non-object `out` in `applyLook`.
- **`packages/sim/src/core/loop.ts`:** Guarded nullish/non-object `outStep` in `TickLoop.advance` and used `Math.max(0, ...)` in `msUntilNext()` / `alpha` (`+0`, zero Biome warnings).
- **`packages/sim/src/core/path.ts`:** Rejected arrays and short `look` arrays in `isValidKeyframe`, guarded nullish `world` and non-array `keyframes` in `startPath`, and added empty/corrupt `keyframes`, negative/`NaN` `ticks`, invalid `circumferenceM <= 0`, missing `view.pos`, and outbox array checks in `stepPath`.
- **`packages/sim/src/core/pos.ts`:** Rejected nullish/non-object/array `pos` in `wrapPos` and normalized `-0 -> +0` on `ts0`/`s`.
- **`packages/sim/src/core/sim.ts`:** Guarded `copyInput` against nullish/non-object args; guarded `stepWorld` against nullish/partial `world`, `input`, `consumed`, non-array `systems`, and malformed `system.tick` entries while keeping `world.tick` finite.
- **`packages/sim/src/core/systems.ts`:** Guarded `orderSystems` against nullish `modules` / `mod` and rejected empty/non-string `s.name`, non-finite `s.order`, and missing `s.tick`.
- **`packages/sim/src/core/world.ts`:** Guarded non-iterable `flags` in `createWorld`, nullish `from`/`to` in `copyPos`, array `pos` in `isFinitePos`, nullish `world` / partial `view` in `teleport`/`setRing`/`setMode`, and non-object/array `spec` in `setRing`.
- **`packages/sim/src/core/guards.test.ts`:** Added unit tests exercising every defensive path plus deterministic finite-tick parity (`0` raw `performance.now()`).

## Verification

- `pnpm exec biome check packages/sim/src/core/{input,look,loop,path,pos,sim,systems,world,guards.test}.ts`: PASS (`9` files, `0` errors, `0` warnings)
- `pnpm --filter @arcward/sim typecheck`: PASS
- `pnpm --filter @arcward/sim exec vitest run src/core/guards.test.ts`: `1/1` file (`3/3` tests) PASS
- `pnpm --filter @arcward/sim exec vitest run --project node`: `47 passed | 1 skipped (48)` files, `384 passed | 1 skipped (385)` tests PASS (`src/water/capture.test.ts` pre-existing skip on `main`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports, wasm-budget, no-innerhtml`)
- `pnpm exec turbo run typecheck lint --affected`: `44/44` tasks PASS
