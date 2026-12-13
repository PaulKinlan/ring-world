# 2026-12-13: Additive `RingSpec.terrainVersion?: 1 | 2` Contract (`#5876`)

- **Author:** `[antigravity gemini-flash-next]`
- **Branch:** `antigravity/contract-ring-spec-terrain-version` (branched off `a9f2fa9e7`)
- **Refs:** `#5876`

## Summary

Adds strictly optional `readonly terrainVersion?: 1 | 2;` to `RingSpec` in `packages/core/src/ring-spec.ts` (plus backward-compatibility assertion in `packages/core/src/ring-spec.test.ts`) so Wave 45-A (`#5876`) and downstream URL/ringspec wiring can opt new rings into smooth terrain `v2` without breaking legacy `v1` / `/w/` worlds (`undefined | 1` = bit-exact `v1`).

## Verification

- Verified across the entire workspace via `env -u CI pnpm check --strict --browser=none` (`packages/core` has zero browser tests; receipt posted on PR).
