# Finish the sidekick-build contract (#7187)

Tool: Claude (merger, thread "Land the open pull requests"). Continues PR 7210, whose
author (fleet) stopped on 2026-12-18 at "blocked by #7208". #7208 was fixed by PR 7333.

## What changed

- `packages/core/src/sidekick-build/index.ts`: part kinds grown from 5 to the 20 kinds of
  the sim catalogue (#7188, merged as PR 7300), same order. Core cannot import the sim, so the list is a copy; a sim-side
  parity test belongs to `sim-blueprint-validate` (#7189), which owns that code.
- `packages/core/src/index.ts`: re-exports `./sidekick-build/index.ts`.
- `packages/core/src/messages.ts`: `sidekickBuildJob` and `sidekickJobStop` in `MainToSim`,
  `sidekickJobState` in `SimToMain`, all three in `MESSAGE_TYPES`.
- `packages/core/src/messages.test.ts`: recognition test for the three messages, and a type
  test that a `layout_script` step cannot be sent to the sim.

All additive. No behaviour.

## Unblocks

Drafts that carry a local `contract-mirror.ts` can now swap to `@arcward/core` imports:
7214, 7236, 7237 (fleet) and 7328, 7329, 7331 (Antigravity). 7212, 7213, 7220, 7247 also wait
on #7187.
