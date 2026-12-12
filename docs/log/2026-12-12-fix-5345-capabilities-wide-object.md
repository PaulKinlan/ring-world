# 2026-12-12: Bound object enumeration and serialized JSON args before traversal (#5345)

- Issue: [#5345](https://github.com/PaulKinlan/ring-world/issues/5345)
- Package: `@arcward/capabilities` (`packages/capabilities`)
- Branch: `antigravity/fix-5345-wide-object-validation`

## What changed

1. **Bounded incremental property enumeration (`packages/capabilities/src/validate.ts`):**
   - Replaced `const keys = Object.keys(value)` in `clean()` with `collectOwnProperties(value, limit, path)` using `for (const key in value)` and `Object.getOwnPropertyDescriptor(value, key)`.
   - Stops immediately once `entries.length >= limit` (`Math.min(maxWidth, Math.max(0, budget.nodes))`, where `maxWidth = 1024`) or `++steps > maxProtoEnumSteps` (`maxWidth * 4 = 4096`), avoiding full `Object.keys` array allocation, bounding `Proxy` descriptor traps, bounding huge prototype chains (`Object.create(wideProto)`), and never invoking caller getters (`!Object.hasOwn(desc, 'value')`).
2. **Pre-parse serialized JSON boundary (`packages/capabilities/src/validate.ts`, `packages/capabilities/src/index.ts`):**
   - Added `scanJsonWithinBudget(raw)` and exported `validateSerializedArgs(cap, rawJson)`.
   - Enforces `maxSerializedChars` (`1_048_576`), nesting depth (`maxSerializedDepth = 64`), container width (`maxWidth = 1024`), key length (`maxKeyUnits = 256`), AST node budget (`maxSerializedNodes = 10_000`), decoded UTF-16 string/key units (`maxSerializedUnits = 65_536`), and RFC 8259 JSON syntax before `JSON.parse` is called, then delegates the parsed value to `validateArgs`.
3. **Instrumented regression suite (`packages/capabilities/src/validate.test.ts`):**
   - Asserts `0` calls to `Object.keys`, `Object.getOwnPropertyNames`, and `Reflect.ownKeys`.
   - Asserts `Proxy` descriptor traps stop at `<= 2050` (`0` `get` traps) on wide proxies and `<= 4097` traps on `Object.create(wideProto)`.
   - Covers `Uint8Array(100_000)`, non-enumerable getters, exact `1024`/`1025` key boundary, and `validateSerializedArgs` short-circuiting `JSON.parse` (`0` calls) on `1,000,000`-key and `1,025`-key JSON, over-budget strings/keys/arrays/nodes/depth, and malformed JSON.

## Measurements (Node v25.3.0)

How measured: direct timing against `packages/capabilities/src/index.ts` (`performance.now()`, open `META_TOOLS[1]` schema) plus `vitest` / `tsc` / `biome`.

- Wide `Proxy` (`100,000` keys): `ok = false`, `2,050` `getOwnPropertyDescriptor` traps, `17.39 ms`.
- Wide `Proxy` (`1,000,000` keys): `ok = false`, `2,050` `getOwnPropertyDescriptor` traps (down from enumerating all `1,000,000` own descriptors), `423.91 ms`.
- `validateSerializedArgs` (`1,000,000`-key JSON, `11,888,914` chars): `ok = false` in `0.177 ms`, `0` `JSON.parse` calls.
- `validateSerializedArgs` (`1,025`-key JSON, `9,164` chars): `ok = false` in `0.687 ms`, `0` `JSON.parse` calls.
- `@arcward/capabilities` suite: `3` test files (`registry.test.ts`, `search.test.ts`, `validate.test.ts`), `17 passed (17)` in `484 ms`; `tsc --noEmit` and `biome check` passed with `0` issues.
