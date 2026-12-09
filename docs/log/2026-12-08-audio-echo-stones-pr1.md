# 2026-12-08 — `audio-echo-stones` PR 1/3 (`@arcward/audio` Resonance Echo-Stone DSP & Player)

- **Tool / Model:** Antigravity (`gemini-4-neon-xhigh`, `@render-trees`)
- **Task:** `docs/tasks/audio-echo-stones.md` — PR 1/3 (`Refs #193`)
- **Branch:** `antigravity/feat-193-echo-stones-audio`
- **Scope:** Strictly `packages/audio/src/echo-stones/**` + additive exports in `packages/audio/src/index.ts`. Zero `packages/core`, `pnpm-lock.yaml`, `soundscape/`, or `chimes/` edits. Strictly behind `?flags=echo-stones` (dormant / zero cost when idle).

## Status

- Claimed `#193` PR 1/3 and opened draft PR to establish claim lock.
- Writing TDD unit tests first (`packages/audio/src/echo-stones/echo-stones.test.ts`), then implementing `types.ts`, `voice.ts`, `player.ts`, and additive `packages/audio/src/index.ts` exports.
