# Session log: modularize `packages/sim/src/player/capsule.ts` (#6966)

- **Date:** 2026-12-16
- **Issue:** #6966 (Refs #5374)
- **Branch:** `antigravity/sim-player-capsule-split-6966`

## Summary

Split `packages/sim/src/player/capsule.ts` (`1,510` LOC — largest remaining god-file in `packages/sim`) into 6 strictly acyclic modules all `<= 581` LOC (`<= 600` LOC ceiling), preserving all 32 exports (`3` types + `29` constants/functions, including 10 re-exports) and bit-for-bit `@arcward/detmath` / WASM determinism identically:

| File | LOC | Responsibility |
| --- | --- | --- |
| `packages/sim/src/player/capsule-types.ts` | `382` | Public capsule constants/types, frame transforms (`localToRingPos`, `ringPosToLocal`), state lifecycle helpers, scratch buffers, and stationary cache bridge |
| `packages/sim/src/player/capsule-heightfield.ts` | `401` | Analytic `createHeightFieldGround` stand-in with swept hemisphere clearance probes |
| `packages/sim/src/player/capsule-wasm.ts` | `197` | Zero-allocation flat-ground WASM fast path and WASM sweep-and-slide step driver |
| `packages/sim/src/player/capsule-slide.ts` | `581` | Pure-TS kinematic integration, sweep-and-slide, bounded curb step-up, curved walkable terrain-conform, and downhill ground snap/probe |
| `packages/sim/src/player/capsule-step.ts` | `224` | `stepCapsule` entry point and `didLastStepUseSupportCache` query hook |
| `packages/sim/src/player/capsule.ts` | `36` | Thin facade re-exporting all 32 public symbols (`3` types + `29` constants/functions) |

Graduated `packages/sim/src/player/capsule.ts` (`1,510` LOC cap) completely out of `tools/check/src/ratchets/god-files-allowlist.json`.

## Checks & Budgets

- Targeted `@arcward/sim` player suite (`vitest run --project node src/player/`): `7 passed (7)` files, `82 passed (82)` tests (`player controller tick (hilly ground): 20.60 us` vs `300 us` budget; `traversal-feel hilly sprint tick: 46.54 us` vs `300 us` budget).
- `node tools/check/src/cli.ts`: `24/24` repo checks passed.
- Stage-1 off-GPU check (`env -u CI pnpm check --strict --browser=none` on `17957079f`): passed in `70 s` (`Tasks: 14 successful, 14 total`; `@arcward/sim:test:node` `122 passed | 1 skipped (123)` / `949 passed | 1 skipped (950)`; `@arcward/web:test:node` `484/484` / `2943/2943`; `bundle-budget: passed`).
- Stage-2 full `pnpm check` (including browser tests) executed on the `origin/main`-merged PR head (recorded in PR #6967 comment).
