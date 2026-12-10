# 2026-12-10 — `@arcward/ringspec` Prototype-Safe `canonicalValue`, Hoisted `TextEncoder`, Finite `quantiseCircumference`, Lowercase `generator` & RGB Guards

- **Agent:** `[antigravity gemini-4-neon]` (`m2-world`)
- **Branch:** `antigravity/fix-ringspec-key-quantise-gen-guards`
- **Scope:** `packages/ringspec/src/{key.ts,generate.ts,validate.ts,ringspec.test.ts,cylinder.test.ts}`

## What changed

1. **Prototype-safe `canonicalValue` & hoisted `TextEncoder` (`packages/ringspec/src/key.ts`):**
   - Changed `canonicalValue` object accumulator from `{}` to `Object.create(null)` so an own `'__proto__'` key on an untrusted spec serializes cleanly as a JSON property instead of invoking `Object.prototype.__proto__`.
   - Hoisted module-level `const utf8 = new TextEncoder()` so `specFingerprint` and `ringKey` stop allocating a fresh `TextEncoder` on every call.
2. **Finite `quantiseCircumference` guard & lowercase `generator` override normalization (`packages/ringspec/src/generate.ts`):**
   - Guarded `maxQuantumN = Math.floor(Number.MAX_VALUE / q)` with `Number.isFinite(rawMaxQuantumN) ? rawMaxQuantumN : Number.MAX_SAFE_INTEGER` so tiny positive `quantumM` values (e.g. `1e-308`) never overflow `maxQuantumN` to `Infinity` (0-ULP unchanged for all `quantumM >= 1`).
   - Normalized `o.generator` via `.trim().toLowerCase()` (matching `@arcward/address`'s `normaliseGen`) so mixed-case / whitespace overrides like `'  ONEILL-BANDED-V1  '` or `'  RING-V1 '` normalize cleanly and round-trip idempotently.
3. **Strict 3-channel RGB validation (`packages/ringspec/src/validate.ts`):**
   - Added `missing star colorRGB` check for missing/non-3-element `star.colorRGB` and tightened `atmosphere.tintRGB` check to `length !== 3`.

## Verification & measurements

- `./node_modules/.bin/biome check packages/ringspec/src/` — `14` files, `0` errors
- `./node_modules/.bin/tsc -p packages/ringspec/tsconfig.json --noEmit` — `0` errors
- `node tools/check/src/cli.ts` — `17/17` repo checks PASS
- `./node_modules/.bin/vitest run --root packages/ringspec --project node` — `5/5` files, `35/35 PASS` (`1.12 s`; `golden.test.ts` PASS, `ringspec.test.ts` 25/25 incl. 10,000 random names, `cylinder.test.ts` 3/3, `class-atmosphere.test.ts` 4/4, live Cloudflare `workerd.test.ts` 2/2 `318 ms`)
