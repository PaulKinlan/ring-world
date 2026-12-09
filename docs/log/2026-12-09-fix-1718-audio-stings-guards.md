# 2026-12-09 — Fix audio stings createContext retries/throws, connect() cleanup, unknown trigger kind & muted partial reset (#1718)

**Tool / model:** Antigravity (`gemini-4-neon`), worker `@water-border`
**Issue:** #1718
**Branch:** `antigravity/fix-1718-audio-stings-guards`

## What changed
- `packages/audio/src/stings/player.ts`:
  - Added `contextAttempted` guard and `try/catch` around `createCtxFn()` inside `ensureContext()` so unavailable or throwing Web Audio context factories are attempted at most once and never throw unhandled exceptions out of `play()`.
  - Wrapped `c.createGain()` / `src.connect(...)` / `shotGain.connect(out)` alongside `src.start()` in the `stopSource(src, shotGain)` cleanup `try/catch` so throwing `connect()` calls disconnect both `src` and `shotGain` rather than leaking connected nodes.
  - Coerced `const next = Boolean(mono)` ahead of comparing `params.mono !== next` in `setMono()`.
- `packages/audio/src/stings/voice.ts`:
  - Validated `isStingKind(kind)` in `StingVoice.trigger()` (returning `0` after `this.reset()` instead of falling through into `'arch-reveal'` and returning `undefined`).
  - Guarded `!Number.isFinite(durationS) || durationS <= 0` in `renderStingToBuffers()` to return empty `Float32Array(0)` stereo buffers rather than `new Float32Array(NaN)`.
  - Reset active partials (`this.reset()`) in `StingVoice.render()` on the `!(catGain > 0)` silent fast path so muted cues cannot remain frozen and burst out if gain is later unmuted.
- `packages/audio/src/stings/stings.test.ts`:
  - Added regression coverage for unavailable/throwing `createContext` single-attempt guards, throwing `shotGain.connect(out)` cleanup of both `src` and `shotGain`, unknown runtime `kind` in `trigger()` and `renderStingToBuffers()`, and muted partial reset preventing stale bursts upon unmuting.

## Verification
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/audio typecheck`: PASS (`tsc --noEmit`)
- `pnpm --filter @arcward/audio lint`: PASS (`biome check .`, `122` files, `0` issues)
- `pnpm --filter @arcward/audio exec vitest run src/stings/stings.test.ts`: PASS (`5/5` tests; `128-frame stereo discovery` `0.0101 ms/quantum` normalised vs `< 0.10 ms` real budget)
- `pnpm --filter @arcward/audio exec vitest run --project chromium-isolated src/stings/start.browser.test.ts`: PASS (`1/1` test, `1.34 s`)
