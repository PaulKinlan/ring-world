# 2026-12-08 — Fix obs dropped-record accounting, O(N²) drain, and utf8Length lone surrogates (#505)

**Tool / model:** Antigravity (`gemini-4-neon`)  
**Issue:** #505  
**Branch:** `antigravity/fix-505-obs-batch-dropped`

## What was broken

1. **Silent dropped-record undercounting in `networkSink` (`packages/obs/src/sinks/network.ts`):** `next()` only added `r.dropped` to `stats.dropped` when `r.bodies.length === 0`. Whenever `splitBatches()` dropped oversized/unserialisable records while still emitting at least one valid batch body, `g.records.splice(0, n)` removed those dropped records without incrementing `stats.dropped`.
2. **`O(N²)` re-serialisation on multi-batch drain (`packages/obs/src/sinks/network.ts`):** `next()` called `splitBatches()` over the entire `g.records` queue (up to `NETWORK_BUFFER_MAX = 20000`) just to take `r.bodies[0]` and splice `r.covers[0]`. Draining a 60-record queue across ~15 batches invoked `JSON.stringify` 930 times instead of ~75.
3. **Lone high surrogate miscount in `utf8Length()` (`packages/obs/src/batch.ts`):** High surrogates (`0xd800..0xdbff`) unconditionally counted 4 bytes and incremented `i++` without checking whether the following code unit was a low surrogate (`0xdc00..0xdfff`). A lone high surrogate (e.g. produced by `.slice()` in `shrink()` / `scrubText()`) skipped the following character and diverged from `TextEncoder` (undercounting multibyte followers).

## What changed

- `packages/obs/src/batch.ts`:
  - Fixed `utf8Length()` to treat a high surrogate as a 4-byte pair only when `i + 1 < s.length` and the next code unit is in `0xdc00..0xdfff`; otherwise it counts 3 bytes (matching WHATWG UTF-8 `U+FFFD` replacement in `TextEncoder`) without skipping the next code unit.
  - Extracted shared `batchEnvelope()` and `fitRecord()` helpers with an `O(1)` early exit when `!(base < maxBytes)`.
  - Added `takeNextBatch(ctx, records, maxBytes)` returning `{ body, consumed, dropped }` for only the first batch prefix, stopping as soon as the next valid record overflows `maxBytes`.
- `packages/obs/src/sinks/network.ts`:
  - Switched `next()` from `splitBatches()` to `takeNextBatch()`, unconditionally adding `r.dropped` to `stats.dropped` and shifting empty groups immediately.
- `packages/obs/src/batch.test.ts` & `packages/obs/src/network.test.ts`:
  - Added regression tests covering lone high/low surrogates vs `TextEncoder`, `takeNextBatch` prefix drop accounting and tiny-envelope fallback, `networkSink` dropped-record accounting across mixed and all-dropped groups, and `O(N)` serialisation count verification.

## Verification

- Before fix (`vitest run src/batch.test.ts src/network.test.ts`): 5 new assertions failed (`utf8Length('\uD83E')` returned `4` vs `3`, `stats.dropped` returned `0` vs `2`, multi-batch serialisations hit `930` vs `<= 90`).
- After fix: `batch.test.ts` (7/7) and `network.test.ts` (9/9) pass; full `pnpm check` passes.
