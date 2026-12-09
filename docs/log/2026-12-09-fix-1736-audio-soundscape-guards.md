# 2026-12-09 — Fix audio soundscape mono collapse on right===null, inactive LFO gating, pending queue coalescing & detached-port stats (#1736)

**Tool / model:** Antigravity (`gemini-4-neon`), worker `@water-border`
**Issue:** #1736
**Branch:** `antigravity/fix-1736-audio-soundscape-guards`

## What changed
- `packages/audio/src/soundscape/voice.ts`:
  - Computed `hasRight = right !== null` before `computeSoundscapeTargets()` and forced `p.mono = true` on `#sanitizedScratch` whenever `!hasRight`, so single-channel outputs preserve hard-right rim shear (`rimPan = +1`), waterfalls (`waterfallPan = +1`), water, cave drips, biome chorus grains, and FDN cave reverb instead of silently discarding `dryR`.
  - Moved the 9 per-block `Math.sin()` LFO evaluations (`rimLobe`, `hissLfo`, `hissLfoB`, `folLfoL`, `folLfoR`, `wfChurn`) behind their respective layer active flags (`rimActive`, `hissActive`, `foliageActive`, `wfActive`).
- `packages/audio/src/soundscape/start.ts`:
  - Coalesced pending `{ type: 'params' }`, `{ type: 'motion' }`, and `{ type: 'windOverride' }` messages in-place during `ctx.audioWorklet.addModule()` startup (resetting indices in `teardown()` and before flush) while preserving all `{ type: 'stats' }` requests.
  - Guarded `node.port.postMessage()` in `send()` (returning `boolean`) and during pending flush so detached-port `stats()` deletes its `waiting` entry and rejects cleanly instead of hanging forever.
  - Wrapped `output.gain.value = safe` fallback in `try/catch` inside `setVolume()`.
- `packages/audio/src/soundscape/voice.test.ts` & `packages/audio/src/soundscape/start.test.ts`:
  - Added regression tests verifying `right === null` parity against explicit `mono: true` for hard-right rim shear + waterfall layers, pending `params`/`motion`/`windOverride` coalescing preserving `stats`, and clean rejection on detached-port `stats()`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/audio lint`: PASS (`biome check .`, `122` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run src/soundscape/`: PASS (all Node soundscape tests; `128-frame stereo render` `0.0330 ms/quantum` normalised vs `< 0.25 ms` budget)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/soundscape/start.browser.test.ts`: PASS (`2/2` tests, `2.60 s`)
