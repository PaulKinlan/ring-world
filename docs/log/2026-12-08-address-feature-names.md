# 2026-12-08 — M1.6 `address-feature-names` (`#457`)

- **Tool / model:** Antigravity (`gemini-pro-next`, `@render-trees`)
- **Task:** [`docs/tasks/address-feature-names.md`](../tasks/address-feature-names.md) (issue `#457`, M1.6 Wave 5)
- **Branch:** `antigravity/address-feature-names-457` (branched from `origin/main` `e6466a6`)
- **Feature flag:** No visible effect yet (pure library export with no UI/runtime caller wired in this task), so no flag file was added.

## What changed

Strictly inside `owns`:
- [`packages/address/src/feature-names.ts`](../../packages/address/src/feature-names.ts):
  - Implemented pure, deterministic, stateless `featureName(kind: string, nameSeed: number): string`.
  - Uses a reusable 8-byte `DataView` (little-endian `getUint32`) + Murmur3 finalizer + Weyl-sequence step so integers (including negative and `> 2^32` safe integers), floats, and `±Infinity` mix deterministically and endian-independently (`-0` and `NaN` collapse to `+0`).
  - Builds words strictly through `ONSETS`, `VOWELS`, `CODAS`, and `syllable()` from `packages/address/src/syllables.ts`, weighting internal syllables toward open `CV` (`12/20` internally, `8/20` word-finally) so generated names match the tone of `"Tavu"` and `"Mirel"`.
  - Selects among three shapes — 10% single 2-syllable root, 55% single 3-syllable root, 35% two 2-syllable roots (max 13 base chars; max 25 rendered chars across all templates, strictly `<= 28`).
  - Provides 4 phrasing templates (`>= 3` required) for every `FeatureKind` in `docs/tasks/contract-explore.md`: `peak`, `ridge`, `canyon`, `basin`, `vista`, `shore`, `waterfall`. Uses `Object.hasOwn(KIND_FORMS, kind)` so unknown kinds (including `Object.prototype` property names such as `toString`, `constructor`, and `__proto__`) return the bare generated word(s).
  - Guards every candidate via `decodeSector` from `packages/address/src/sector.ts` — rejecting both any generated two-word root pair (`w1-w2`) and any rendered two-word form (with or without leading `the `, which matters because English `basin` and `vale` decompose into valid syllables in `syllables.ts`).
- [`packages/address/src/index.ts`](../../packages/address/src/index.ts): added one export line `export { featureName } from './feature-names.ts';`.
- [`packages/address/src/feature-names.test.ts`](../../packages/address/src/feature-names.test.ts): tests determinism & edge seeds, `>= 3` distinct forms for all 7 `contract-explore` kinds, bare output for unknown and prototype keys, 100,000-seed checks across mixed kinds, `basin`, and `unknown` (non-empty, `<= 28` chars, casing, syllable-table membership, zero `decodeSector` collisions, repeat rate `< 2%`), committed 50-name golden table, and the 1,000-name timing budget (`10×` threshold per `AGENTS.md` rule 9).

## Measurements

- **1,000-name throughput** (`vitest run`, Apple Silicon Node, after 200-call JIT warmup): **`0.61 ms`** (budget: `< 5 ms`; test threshold: `< 50 ms`).
- **100,000-seed duplicate rate** (budget: `< 2%`):
  - `peak` (single known kind): `260 / 100,000` (`0.260%`).
  - `unknown` (single bare form): `917 / 100,000` (`0.917%`).
  - Mixed across the 7 kinds + `basin` + `unknown`: all `< 2%`, `0` invalid lengths (`> 28`), `0` casing mismatches, `0` `decodeSector` hits.

## Verification

- `npx biome check packages/address/src/{feature-names.ts,feature-names.test.ts,index.ts}` — pass (0 errors/warnings).
- `pnpm --filter @arcward/address exec tsc --noEmit` — pass.
- `node tools/check/src/cli.ts` — pass.
- `pnpm --filter @arcward/address exec vitest run` — pass (`5/5` files, `83/83` tests, `777 ms`).

## Decisions / follow-ups

- None; rude-word filtering and builders' names remain out of scope per the task spec.
