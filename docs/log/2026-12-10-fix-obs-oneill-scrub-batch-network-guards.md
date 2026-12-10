# 2026-12-10 — `@arcward/obs` O’Neill Cylinder Query Preservation, Surrogate-Safe Truncation, Batch & Missing-`fetch` Guards

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-obs-oneill-scrub-batch-network-guards`
- **Scope:** `packages/obs/src/{scrub.ts,batch.ts,sinks/network.ts,scrub.test.ts,batch.test.ts,network.test.ts}`

## What changed

1. **O’Neill cylinder query keys & surrogate-safe stack truncation (`packages/obs/src/scrub.ts`):**
   - Added `'ends'` and `'bands'` to `WORLD_QUERY_KEYS` (matching canonical `@arcward/address` query parameters from Design 36 / `#2219`) so O’Neill cylinder world addresses (`/r/...?ends=caps&bands=6&gen=oneill-banded-v1`) survive `scrubContextAddress` intact for one-click crash repro links while non-address query secrets remain stripped.
   - Extracted shared `truncateSafe(s, max)` and used it in both `scrubText` and `scrubStack`, preventing lone UTF-16 high surrogates when capping 512-char stack lines containing astral characters.
2. **Batch serialization guards & surrogate-safe shrinking (`packages/obs/src/batch.ts`):**
   - Added `sliceSafe(s, max)` and used it inside `shrink()` for `msg`, `stack`, `src`, and `n` so shrinking oversized error/event records never splits UTF-16 surrogate pairs.
   - Guarded `takeNextBatch` and `splitBatches` against non-array `records` inputs (returning empty results instead of throwing `TypeError`).
   - Updated `takeNextBatch` to count nullish and non-object slots (`!rec || typeof rec !== 'object'`) in `dropped`, matching `splitBatches`.
3. **Missing-`fetch` runtime resilience (`packages/obs/src/sinks/network.ts`):**
   - Guarded `globalThis.fetch` binding in `networkSink` (and `performance.now` fallback) so constructing the sink in minimal environments without `globalThis.fetch` does not throw `TypeError`; regular flushes cleanly increment `stats.failed` while `beacon` delivery continues to work.

## Verification & measurements

- `./node_modules/.bin/biome check packages/obs/src/` — `28` files, `0` errors
- `./node_modules/.bin/tsc -p packages/obs/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/obs --project node` — `9/9` files, `96/96 PASS` (`506 ms`)
