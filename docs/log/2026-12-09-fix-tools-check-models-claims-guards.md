# 2026-12-09 — Harden `tools/check` Models Gate, Claims Matcher & Decision Guards

- **Agent / Model:** `antigravity gemini-4-neon` (swarm worker `testkit-fix`)
- **Branch:** `antigravity/fix-tools-check-models-claims-guards`

## Summary of Changes

Strictly scoped to `tools/check/src/{models.ts,models.test.ts,claims.ts,claims.test.ts,decisions.ts}` (100% disjoint from PR #2131's `cli.ts`, `no-innerhtml.ts`, `wasm-budget.ts`, `wasm-and-dom.test.ts`):

1. **`tools/check/src/models.ts`**
   - Tightened `.glb` hash verification from `.includes(`.${hash8}.glb`)` to `.endsWith(`.${hash8}.glb`)`.
   - Validated GLB header total length (`dv.getUint32(8, true) === bytes.byteLength`) and 4-byte JSON chunk alignment (`jsonLen % 4 === 0`).
   - Rejected non-integer, negative, `NaN`, or non-multiple-of-3 LOD `firstIndex`/`indexCount` values (closing `Math.floor(NaN / 3) > maxTris === false` letting corrupt LODs pass CI).
   - Rejected duplicate `id` entries inside `assets/models/manifest.json` and guarded `parseSourceMd()` against non-string `text`.
2. **`tools/check/src/claims.ts`**
   - Normalized backslashes (`\\` -> `/`) in `normalizePattern()`, guarded nullish/non-string inputs across `extractLinkedIssues()`, `pathMatchesPattern()`, `parseLatestClaim()`, `findFileOverlaps()`, and `checkPathsAgainstPrs()`, and guarded `NaN` timestamps in `parseLatestClaim()` sorting.
3. **`tools/check/src/decisions.ts`**
   - Guarded `attributesPaulAsDecider()` against non-string inputs.
4. **Tests**
   - Added regression tests in `tools/check/src/models.test.ts` and `tools/check/src/claims.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm exec biome check tools/check/src/models.ts tools/check/src/models.test.ts tools/check/src/claims.ts tools/check/src/claims.test.ts tools/check/src/decisions.ts`: PASS (`5` files, `0` issues)
- `pnpm --filter @arcward/tool-check exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/tool-check exec vitest run`: **5/5 files, 39/39 tests PASS** (`268 ms`)
