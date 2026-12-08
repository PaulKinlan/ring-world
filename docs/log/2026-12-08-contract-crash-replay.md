# 2026-12-08 — Additive `contract-crash-replay` messages in `@arcward/core` (`Refs #181`)

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/contract-crash-replay-181`
- **Spec:** `docs/tasks/sim-crash-replay.md` (`Refs #181`)

## Summary

Added the strictly additive `MainToSim` / `SimToMain` message pair specified in `docs/tasks/sim-crash-replay.md` to unblock PR 2/2 of `#181`:

- `MainToSim`: `M<'exportCrashReplay', { id: number }>`
- `SimToMain`: `M<'crashReplay', { id: number; encoded: string; byteLength: number; error?: string }>`
- Updated `MESSAGE_TYPES` in `packages/core/src/messages.ts` and added unit test coverage in `packages/core/src/messages.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/core run lint`: PASS
- `pnpm --filter @arcward/core exec vitest run`: PASS
- Full-workspace `pnpm exec turbo run typecheck --force --concurrency=3`: PASS
