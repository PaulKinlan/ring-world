# 2026-12-10: contract for live spin gravity

Tool: Claude (Sonnet 5.5), working with the fork owner.

Adds the additive `@arcward/core` contract that the `spin-gravity` task (`docs/tasks/spin-gravity.md`) consumes: pure spin helpers in `spin.ts` (gravity from radius and spin speed, spin speed for a gravity, rpm conversions, the zero-spin test and the rotating-frame acceleration), a `setSpin` message to the render and sim workers, and optional `spinMps`, `gravityG` and `effectiveG` fields on the sim `view` message. Nothing existing changes: every addition is a new export, message or optional field.

Not checked here: a full local `pnpm check` (no install on this machine this session), so this relies on CI for the whole workspace type-check and tests.
