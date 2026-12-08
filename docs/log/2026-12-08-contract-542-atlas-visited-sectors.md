# 2026-12-08: add optional visitedSectors and sectorKey helpers to AtlasSnapshot (#542)

Agent: Antigravity (`gemini-4-neon`). Strictly additive `@arcward/core` `contract` PR implementing issue `#542` (`contract(core/explore): persist optional visitedSectors keys on AtlasSnapshot`).

## What changed

- `packages/core/src/explore.ts`:
  - Added canonical sector-key helpers matching `featureRefKey` / `parseFeatureRefKey` conventions:
    - `sectorKey(i: number, j: number): string` — formats canonical `"i/j"` safe-integer sector keys (normalizing `-0` to `0`, throwing `RangeError` for non-safe integers).
    - `parseSectorKey(key: string): { i: number; j: number } | null` — inverse parser rejecting malformed, non-canonical (`-0`, leading zeros, `+`, whitespace), and out-of-range keys.
  - Added strictly optional `visitedSectors?: string[];` to `AtlasSnapshot` so `ATLAS_VERSION = 1` snapshots without `visitedSectors` remain fully backwards-compatible while new snapshots can persist the exact set of visited `"i/j"` sector keys.
  - Re-exported automatically via `packages/core/src/index.ts` (`export * from './explore.ts'`).
- `packages/core/src/explore.test.ts`:
  - Added unit tests for `sectorKey` / `parseSectorKey` round-tripping, safe-integer validation, negative `j`, `-0` normalization, and malformed/non-canonical rejection.
  - Added `AtlasSnapshot.visitedSectors` type, `structuredClone`, and `isMessage` coverage alongside legacy snapshots omitting `visitedSectors`.

## Verification

- `node tools/check/src/cli.ts`: passed (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/core lint`: clean (35 files, 0 issues).
- `pnpm --filter @arcward/core test`: **10/10 files, 87/87 tests passed** (`284 ms`).
- `pnpm exec turbo run typecheck lint`: **50/50** tasks passed across all 25 workspace packages (`2.80 s`).
- `pnpm check:all --concurrency=3`: **75/75** tasks passed across all 25 workspace packages (`1m10.8s`).
- Filed unrelated `found` issue `#555` (`core(seqlock): readConsistent can observe torn reads on ARM64`) observed once in `@arcward/transport` `snapshot.browser.test.ts` during an earlier run on `main`.

## Downstream follow-up

- Downstream consumers (`packages/sim/src/atlas/atlas.ts` in PR #474 and `apps/web/src/atlas-store/validate.ts`) remain strictly outside this `packages/core`-only `contract` PR and can adopt `visitedSectors` and `sectorKey`/`parseSectorKey` once this additive contract merges.
