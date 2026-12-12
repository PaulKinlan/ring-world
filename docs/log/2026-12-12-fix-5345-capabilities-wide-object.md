# 2026-12-12: Bound object enumeration and serialized JSON args before traversal (#5345)

- Issue: [#5345](https://github.com/PaulKinlan/ring-world/issues/5345)
- Package: `@arcward/capabilities` (`packages/capabilities`)
- Branch: `antigravity/fix-5345-wide-object-validation`

## Problem

In `packages/capabilities/src/validate.ts`, `clean()` previously called `Object.keys(value)` before checking `keys.length > maxWidth` (`1024`) and `keys.length > budget.nodes`. For a plain object or `Proxy` with `1_000_000` enumerable own properties, `Object.keys(value)` allocates the entire key array and invokes every descriptor/trap across all `1_000_000` properties before returning `{ ok: false }`.

## Plan

1. Replace full `Object.keys(value)` array allocation in `clean()` with bounded incremental enumeration (`for..in` + single `Object.getOwnPropertyDescriptor(value, key)`) that stops immediately upon exceeding `Math.min(maxWidth, budget.nodes)` own enumerable keys or `maxWidth * 4` prototype-chain steps, without executing caller getters or materializing a full key array.
2. Export `validateSerializedArgs(cap, rawJson)` in `packages/capabilities/src/validate.ts` and `packages/capabilities/src/index.ts` as an `O(budget)` pre-parse structural JSON scanner that enforces max serialized size, container width (`<= 1024`), nesting depth (`<= 64`), total AST/container nodes (`<= 10_000`), key length (`<= 256`), and total string/key UTF-16 units (`<= 65_536`) **before** calling `JSON.parse`.
3. Add instrumented regression tests (`Proxy` trap counts, `Object.keys` / `Reflect.ownKeys` spies, wide prototype chain bounds, `JSON.parse` short-circuit on 1M-key serialized JSON) and measure before/after bounds on Node.

## Check Log

- Draft PR opened to lock `#5345`; implementation and verification pending.
