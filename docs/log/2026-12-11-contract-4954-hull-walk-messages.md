# 2026-12-11 — `contract-hull-walk-messages`: Additive worker message contract for G10 Hull Walk (Refs #4954)

- **Tool / model:** `[antigravity render-taa]` (gemini-4-neon-high)
- **Refs:** `#4954` (`web-hull-walk`), `#4952` (`sim-hull-walk`), `#4953` (`render-hull`), `docs/design/60-the-hull-walk.md`
- **Branch:** `antigravity/contract-4954-hull-walk-messages`
- **Label:** `contract` (strictly additive `packages/core` change; zero breaking edits to existing message or contract types)

## What changed (`packages/core/src/**`)

1. **`packages/core/src/hull-walk.ts`** (re-exported via `@generated` `packages/core/src/index.ts`):
   - `HullWalkCommand` (`MainToSim` `'hullWalk'`): `{ op: 'enter' | 'exit' | 'recall' }` or `{ op: 'setComfort', comfort }`.
   - `HullWalkUpdate` / `HullWalkWireState` / `HullWalkWireEvent` (`SimToMain` `'hullWalkState'`): live hull-walk state plus `released` and `tetherReturn` events.
   - `HullWalkRenderView` / `HullWalkRenderBasis` / `HullWalkRenderHatch` (`MainToRender` `'setHullView'`): exterior hull view payload forwarded to `HullPass.setHullView` (`null` when inside).
2. **`packages/core/src/messages.ts` & `packages/core/src/messages.test.ts`:**
   - Added `'hullWalk'`, `'hullWalkState'`, and `'setHullView'` to `MainToSim`, `SimToMain`, `MainToRender`, `MESSAGE_TYPES`, and message envelope tests.
3. **`packages/core/src/hull-walk.test.ts`:**
   - Verifies envelope validation (`isMessage`) across all three additive message types.

## Verification

- `node tools/check/src/exports-cli.ts --write --mode auto --pkg packages/core`
- Full workspace `pnpm check` (`packages/core` has zero browser tests; full workspace typecheck + affected Node tests + builds recorded on the PR).
