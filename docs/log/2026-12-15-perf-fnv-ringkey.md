# 2026-12-15: Optimize `fnv1a64` & `ringKey` canonicalization (#6588)

- **Issue:** #6588 (Refs #5374, #5376)
- **PR:** #6589
- **Branch:** `antigravity/perf-fnv-ringkey`

## Problem
- `packages/rng/src/fnv.ts` (`fnv1a64`) performed float64 `Math.floor(loMul / TWO_32)` and `% TWO_32` on every byte (~15.7 µs for 755 B, ~84.3 µs for 4 KiB).
- `packages/ringspec/src/key.ts` (`canonicalSpec` / `ringKey`) allocated a `WeakSet`, copied via `{ name: _name, ...built }`, cloned into dictionary-mode `Object.create(null)` objects, called `Array.prototype.sort()` on every object (even tiny 2–16-key nested blocks), and allocated a fresh `Uint8Array` via `utf8.encode` on every `ringKey` / `specFingerprint` call.

## Changes
- **`packages/rng/src/fnv.ts`** (`41` LOC):
  - Replaced the float64 div/mod loop in `fnv1a64` with exact 16/32-bit `Math.imul` integer arithmetic (every partial product `< 2^25`), computing the next `lo = Math.imul(x, 0x1b3)` directly to break the loop-carried carry dependency while deriving `carry = (Math.imul(x >>> 16, 0x1b3) + (Math.imul(x & 0xffff, 0x1b3) >>> 16)) >>> 16`.
  - Returns exact `[hi >>> 0, lo >>> 0]` uint32 halves; public API unchanged.
- **`packages/ringspec/src/key.ts`** (`421` LOC):
  - Replaced per-call `WeakSet` cycle tracking with a re-entrancy-safe reusable stack (`stack.includes` up to depth 16, upgrading lazily to a `Set<object>` beyond depth 16, cleared in `finally`).
  - Added `sortKeysInPlace` using insertion sort for `<= 24` keys and a sorted pre-check + `Array.prototype.sort()` for `> 24` keys.
  - Replaced `Object.create(null)` dictionary cloning with plain `{}` objects so `JSON.stringify` runs its fast flat-string path (preserving ECMAScript `OrdinaryOwnPropertyKeys` array-index ordering, `-0`, `NaN`/`Infinity`, lone surrogates, sparse arrays, and own enumerable `toJSON` semantics), using `Object.defineProperty` whenever `k === '__proto__'` so prototypes are never mutated.
  - Avoided the `{ name: _name, ...built }` spread in `ringKey` by skipping root `name` inside `canonicalValue(spec, seen, omitName)` (keeping nested `name` properties intact). No `WeakMap` cache is introduced, so in-place mutations are always reflected immediately.
  - Added `fingerprintUtf8` using `TextEncoder.prototype.encodeInto` into a reusable 4,096-byte scratch buffer when `s.length * 3 <= 4096` (falling back to `utf8.encode` for longer strings).
- **Tests:**
  - `packages/rng/src/reference.test.ts`: added 0-bit-diff checks against the BigInt FNV-1a 64 reference across empty, ASCII, multi-byte UTF-8, `755 B`, `4 KiB`, boundary bytes (`0x00`, `0xff`, alternating, ramp), non-zero-offset `subarray` slices, and 1,024 pseudo-random buffers (verifying both returned uint32 halves).
  - `packages/ringspec/src/key.test.ts`: added byte-for-byte parity tests against the original `JSON.stringify(canonicalValue(...))` reference across all `presets` and `cylinderPresets` (including `classAtmosphere` and `gen: '2'`), `-0`, non-finite numbers, `bigint`s, `undefined`/function/symbol omission, sparse arrays, arrays with `toJSON`, shared DAGs, array-index boundaries (`0`, `00`, `1`, `2`, `10`, `4294967294`, `4294967295`, `-1`), `> 24` keys, special escapes, surrogate pairs, lone surrogates, non-plain prototypes (including a throwing inherited `toJSON` getter), built-ins, own enumerable vs non-enumerable `toJSON`, `__proto__`, deep nesting (`> 16` `Set` upgrade), cycles, post-throw recovery, re-entrant getters, in-place mutation, and UTF-8 payloads exceeding the 4,096-byte scratch buffer.

## Measurements (plain Node v26.8.2, bundled ESM, no SSR getter wrapper)
Input: `ringSpecFromName('amber-hollow', presets.great).spec` (`755 B` canonical UTF-8; exact matching key `1-dev:4e8a1b200330d2f6:d613fb2492f4171f`). Warm steady-state = median of 9 runs (`20,000` iters after `5,000` warmup; `5,000` after `2,000` for `4096 B`).

| Benchmark | Before (median) | After (median) | Speedup |
| --- | ---: | ---: | ---: |
| `fnv1a64` (`755 B`) | `15.658 µs` | `0.959 µs` | **`16.3×`** |
| `fnv1a64` (`4096 B`) | `84.316 µs` | `5.170 µs` | **`16.3×`** |
| `fingerprint64` (`4096 B`) | `84.595 µs` | `5.317 µs` | **`15.9×`** |
| `canonicalSpec` (warm) | `3.722 µs` | `1.567 µs` | **`2.38×`** |
| `ringKey` (warm, same spec) | `19.554 µs` | `2.733 µs` | **`7.15×`** |
| `ringKey` (cold-object, 1,024 distinct specs) | `20.783 µs` | `2.764 µs` | **`7.52×`** |

Un-warmed fresh-process `ringKey` (median of 5 fresh Node processes): first call `232.46 µs` -> `329.50 µs` (one-time bytecode/JIT compile of the larger helper), next 99 unseen specs avg `24.70 µs` -> `22.74 µs` (identical sink `87`).

## Verification
- Targeted Node tests: `@arcward/rng` `4/4` files (`30/30` tests), `@arcward/ringspec` `6/6` files (`43/43` tests, including `workerd.test.ts`).
- Both packages contain `src/golden.browser.test.ts` (`chromium-isolated`), so Stage 1 runs `--browser=none` (`0` Chromium) and Stage 2 runs full `pnpm check --strict` under `[chromium-slot]`; exact-head receipts are posted on PR #6589.
