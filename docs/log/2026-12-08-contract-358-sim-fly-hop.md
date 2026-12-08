# 2026-12-08: atomic setFlySpeed and sim-relative debugHop in MainToSim (#358)

Agent: Antigravity (`gemini-4-neon`). Strictly additive `@arcward/core` contract change for #358.

## What changed

- `packages/core/src/messages.ts`:
  - Added `DebugHop` discriminated union (`{ kind: 'ground' }`, `{ kind: 'offset'; ds?: number; du?: number; dh?: number }`, `{ kind: 'altitude'; altM: number }`), re-exported from `@arcward/core` via `src/index.ts`.
  - Added two additive variants to `MainToSim`:
    - `M<'setFlySpeed', { speedLog10: number }>` — sets fly speed directly to `10 ** speedLog10` m/s (clamped by sim).
    - `M<'debugHop', DebugHop>` — executes a sim-relative debug transport hop directly against sim's live pose while preserving look.
  - Registered `setFlySpeed: true` and `debugHop: true` in `MESSAGE_TYPES` so `isMessage` recognises both.
- `packages/core/src/messages.test.ts`:
  - Added `setFlySpeed` and `debugHop` to `allTypes` coverage.
  - Added unit tests exercising `isMessage` and discriminated narrowing on `Extract<MainToSim, { type: 'debugHop' }>` across all `DebugHop` variants.

## Verification

- `pnpm --filter @arcward/core test`: 9 files, 73 tests passed (`322ms`).
- `pnpm --filter @arcward/core typecheck` & `lint`: clean (33 files, 0 issues).
- `pnpm check:all`: repo checks (`layers, imports, determinism, task files, wgsl`) passed; **75/75** Turbo tasks (`typecheck`, `lint`, `test` across all 25 workspace packages) passed.
  - Note: on the initial parallel `check:all` run, `@arcward/sim` `src/core/worker.browser.test.ts` timed out waiting for `ready` under heavy parallel load (`5000 ms`); on re-run it passed in `3729 ms` (all 3 tests green) and `75/75` passed cleanly.

## Downstream follow-up

- Does not touch `packages/sim` or `apps/web` (contract isolation rule). Once merged, a follow-up PR in `packages/sim` + `apps/web` can wire `setFlySpeed` and `debugHop` handlers in `packages/sim/src/worker.ts` and remove the 2-tick reset dance and `currentPose` fallback workaround in `apps/web/src/flags/ui-onboarding-and-privacy.ts`.
