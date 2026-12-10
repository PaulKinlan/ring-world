# 2026-12-10 — `@arcward/ringspec` Own-Property Overrides, Key/Generator Validation & `specProblems` Hardening (PR `#137`)

- **Tool / model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
- **Branch:** `antigravity/feat-ringspec-proto-gen-validate-hardening`
- **Owned files touched:**
  - `packages/ringspec/src/generate.ts`
  - `packages/ringspec/src/key.ts`
  - `packages/ringspec/src/validate.ts`
  - `packages/ringspec/src/ringspec.test.ts`
  - `docs/log/2026-12-10-feat-ringspec-proto-gen-validate-hardening.md`

## What changed & bugs fixed

1. **`packages/ringspec/src/generate.ts`:**
   - **Own-property override & options guards:** Added `ownProp()` (`Object.hasOwn`) across all 11 `RingOverrides` fields (`ends`, `bands`, `generator`, `ringClass`, `radiusM`, `starClass`, `widthM`, `gravityG`, `light`, `dayLengthS`, `oceanFraction`) and `options.classAtmosphere` so prototype-inherited properties never hijack generation or pollute `corrected`.
   - **Generator ID sanitization:** Rejected C0/DEL/C1 control characters and strings longer than `64` chars in `overrides.generator`, falling back cleanly to `DEFAULT_WORLD_GENERATOR`.
   - **Final circumference finiteness guard:** Guarded `quantiseCircumference()` final product against edge-case `Infinity` overflow.
2. **`packages/ringspec/src/key.ts`:**
   - Validated own `spec.seed` (bigint) and own `spec.gen` (non-empty string without `':'`) in `ringKey()`, preventing `"undefined:..."` or colon-injected keys.
   - Validated own non-empty string `spec.ringClass` in `sectorSizeM()`, throwing `RangeError` on missing/inherited/non-string class IDs.
3. **`packages/ringspec/src/validate.ts`:**
   - Rejected array `star`/`light`/`atmosphere` sub-blocks in `specProblems()`.
   - Added `isValidRgb()` to require 3 finite non-negative numbers for `star.colorRGB` and `atmosphere.tintRGB` (blocking string coercion in `Math.max(...tint)`).
   - Flagged C0/DEL/C1 control characters and oversized `> 64`-char `spec.generator` values.
4. **`packages/ringspec/src/ringspec.test.ts`:**
   - Added regression tests covering prototype-inherited overrides/options, control-char/oversized generator overrides, invalid/colon/inherited `gen`/`seed`/`ringClass` in `ringKey()`/`sectorSizeM()`, and array sub-blocks / non-numeric RGB / control-char generator checks in `specProblems()`.

## Verification

- `pnpm exec biome check packages/ringspec/src/`: **14 files, 0 issues**
- `pnpm exec tsc -p packages/ringspec/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/ringspec` pure-Node Vitest (`golden`, `cylinder`, `class-atmosphere`, `ringspec` incl. 10,000 random rings): **4/4 files, 33/33 PASS** (note: `workerd.test.ts` typecheck leg passes in sandbox; miniflare loopback `127.0.0.1` fetch requires unsandboxed loopback — flagged for verifier)
