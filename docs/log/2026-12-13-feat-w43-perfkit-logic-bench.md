# 2026-12-13 — Unified ABBA Logic Benchmark & Variant Parity Contract (Wave 43-A1, #5853)

Refs `#5853`. Implements the zero-3P-dependency `@arcward/perfkit` logic benchmark and variant
parity contract (`defineLogicBench`, `runLogicBench`, `LogicBenchReport`) per Paul's approved
Waves 43–45 decision.

## Changes

- **`packages/perfkit/src/logic-bench.ts` & `parity.ts`:**
  - Pure Layer-0 modules (`Node` + browser safe, zero 3P dependencies).
  - `defineLogicBench` & `defineLogicVariant` validate benchmark metadata (`id`, `domain`, unique variant `id`s,
    `referenceVariantId`, parity spec).
  - `verifyLogicParity` & `LogicBenchParityError` enforce mandatory output parity across
    `0-ulp`, `exact-int`, `max-abs-diff`, and `custom` modes (supporting scalars, arrays,
    TypedArrays, and plain objects) BEFORE timing or speedup ratios are emitted.
  - `runLogicBench` executes interleaved palindromic `ABBA` warmups and timed cycles across
    arbitrary variant counts (`ts`, `algoV2`, `wasmScalar`, `wasmSimd`), records `p50Us`, `p95Us`,
    `iqr` (`q1Us`, `q3Us`, `iqrUs`), `iqrOverlap`, `speedupX`, optional `allocBytesPerCall` (`null`
    in browsers), and lifecycle metrics (`wireBytesGz`, `coldInitMs`, `linearMemPages`,
    auto-computed `breakEvenCalls`).
- **`packages/perfkit/src/index.ts`:** Re-exports the public logic-benchmark API & types.
- **`packages/perfkit/src/logic-bench.test.ts`:** Unit tests for validation, parity modes,
  fail-closed parity errors + teardown, palindromic `ABBA` scheduling across 4 variants, IQR
  overlap, allocation probes, lifecycle `breakEvenCalls`, and JSON round-trip safety.

## Checks

- Pending `pnpm check --strict --browser=none` (`packages/perfkit` has zero browser tests).
