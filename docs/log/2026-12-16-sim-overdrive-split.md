# Session log: modularize `packages/sim/src/maneuvers/overdrive.ts` (#6953)

- **Date:** 2026-12-16
- **Issue:** #6953 (Refs #5374)
- **Branch:** `antigravity/sim-overdrive-split-6953`

## Summary

Split `packages/sim/src/maneuvers/overdrive.ts` (`1,614` LOC — largest remaining god-file in `packages/sim` after `#6946`) into 6 strictly acyclic modules all `<= 402` LOC (`<= 600` LOC ceiling), preserving all 26 exports (`23` re-exports + `3` dispatchers) and deterministic zero-alloc `@arcward/detmath`-safe arithmetic identically:

| File | LOC | Responsibility |
| --- | --- | --- |
| `packages/sim/src/maneuvers/overdrive-math.ts` | `206` | Deterministic exp/sin/cos/asin, Option B window bands, ring wrap, guards/clamps |
| `packages/sim/src/maneuvers/overdrive-telemetry.ts` | `344` | Craft maneuver profiles, ISA speed of sound, cooling, sonic cones, state constructors |
| `packages/sim/src/maneuvers/overdrive-triggers.ts` | `353` | Boost pulse, barrel roll, split-S triggers, boost-gate crossings, chain combo scoring |
| `packages/sim/src/maneuvers/overdrive-step-ts.ts` | `402` | Pure-TS reference stepper (`stepCraftManeuversIntoTs`, 0-ULP WASM parity) |
| `packages/sim/src/maneuvers/overdrive-wasm.ts` | `289` | Typed-array ABI `packManeuverSlot` / `unpackManeuverSlot` helpers |
| `packages/sim/src/maneuvers/overdrive.ts` | `167` | Batch/slot dispatchers (`stepCraftManeuversInto`/`Batch`/allocating) + public re-exports |

Graduated `packages/sim/src/maneuvers/overdrive.ts` (`1,614` LOC cap) completely out of `tools/check/src/ratchets/god-files-allowlist.json`.
