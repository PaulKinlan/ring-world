# Log — Fix `#998` soundscape worklet int32 seq wraparound & `safeTeardownWorklet` lifecycle

- **Date:** 2026-12-08
- **Tool / Model:** `antigravity hydrogen-l-tf-xhigh`
- **Issue:** `#998` (`bug,found,size-S`)
- **Branch:** `antigravity/fix-998-soundscape-lifecycle`

## Plan

1. Add TDD failing tests in `packages/audio/src/soundscape/worklet.test.ts` (wrapped negative int32 `SEQ_INDEX` updates + non-finite motion rejection) and `packages/audio/src/soundscape/start.test.ts` (output disconnect isolation when `port.close()`/`node.disconnect()` throws, idempotent `onprocessorerror`, and `nextUnderrunDelta` sanitization).
2. Fix `packages/audio/src/soundscape/worklet.ts:126` (`m.seq !== 0 && Number.isFinite(m.heightM) && Number.isFinite(m.speedMps)`).
3. Update `packages/audio/src/soundscape/start.ts` to reuse `safeTeardownWorklet` and `nextUnderrunDelta` from `packages/audio/src/lifecycle.ts` plus idempotent `onprocessorerror` / `ready.catch` / `stopped` post-await guards (matching `start.ts`, `ambience/start.ts`, and `chimes/start.ts`).
4. Verify `@arcward/audio` Node + `chromium-isolated` `soundscape/start.browser.test.ts`, `biome`, `turbo typecheck`, and `node tools/check/src/cli.ts`.
