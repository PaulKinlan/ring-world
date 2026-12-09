# 2026-12-09 — `<= 4,096 B` Zero-Import WAT/WASM Kernel for `@arcward/worldgen` Lore Glyph Synthesis

- **Tool / Model:** `[antigravity gemini-flash-next]` (`player-controller`)
- **Branch:** `antigravity/perf-worldgen-lore-glyphs-wasm` (branched from `origin/main@6857b38b`, `Refs #1266`)
- **Audit Scope across Assigned Candidates (`#4671`):**
  - `packages/sim/src/inventory/pack.ts` (`409` LOC): string/object inventory slot array CRUD (`itemId`, `splice`, bag weight sums) — not a compute/numeric bottleneck.
  - `packages/sim/src/transit/kinematics.ts` (`316` LOC): single-point scalar pose ease (`~20` float ops) and 3-tap wrapper around `@arcward/light`'s already-WASM `lightAtInto`.
  - `packages/worldgen/src/lore/glyphs.ts` (`243` LOC): `generateCultureGlyphs` dominated `generateRingHistory` (`46.74 µs` of `56.90 µs` = `82%`), allocating `BigInt` SplitMix64/PCG32 streams, `Set<string>` stroke-dedup sets, and string signature keys on every attempt across 24 concepts.
- **Owned files (`7` files; zero edits to `packages/worldgen/src/index.ts`, `packages/worldgen/src/lore/index.ts`, `public.ts`, `packages/core`, or `pnpm-lock.yaml`):**
  - `packages/worldgen/src/lore/wasm/glyphs-kernel.wat`
  - `packages/worldgen/src/lore/wasm/glyphs-kernel.wasm` (`2,991 B <= 4,096 B`, zero host imports)
  - `packages/worldgen/src/lore/wasm/build.ts`
  - `packages/worldgen/src/lore/wasm/bytes.ts`
  - `packages/worldgen/src/lore/wasm/runtime.ts`
  - `packages/worldgen/src/lore/wasm/wasm.test.ts`
  - `packages/worldgen/src/lore/glyphs.ts`
  - `docs/log/2026-12-09-worldgen-lore-glyphs-wasm.md`

## Implementation

1. **`packages/worldgen/src/lore/wasm/glyphs-kernel.wat` (`2,991 B`, `0` imports):**
   - Implements bit-exact SplitMix64 (`mix64`), PCG32 (`$pcg_seed`, `$next_int` matching `Pcg32`), xxHash32 (`$hash2`), ECMAScript `Math.round(v * 1000)` (`x - floor(x) >= 0.5`), `f64.sqrt` minimum stroke length guard (`>= 0.12`), and bijective `i64` stroke-signature deduplication across all `24` `LORE_CONCEPT_IDS` and all `4` `BUILDER_STYLE_FAMILIES` + default fallback.
   - Emits `[kind, m0..m4]` milli-coordinates cleanly into `memory` (`[1024..4095]`, 1 linear 64 KiB page) in one synchronous call.
2. **`packages/worldgen/src/lore/wasm/runtime.ts` & `packages/worldgen/src/lore/glyphs.ts`:**
   - Uses a pure-JS base64 decoder (`AudioWorklet`/`workerd`/Worker/Main/Node safe) + synchronous `new WebAssembly.Module(bytes)` instantiation, falling back cleanly to `generateCultureGlyphsTs` when `WebAssembly` is unavailable or forced off (`setForceLoreGlyphsTsFallback`).
   - Reconstructs bit-identical `GlyphStroke` objects via precomputed `MVAL` (`0..10000 / 1000`), bounded interned stroke signature caches (`lineSigCache`, `dotSigCache`), and zero-array-allocation UTF-16 sorting (`joinSortedSignatures`).

## Verification & Measurements (`origin/main@6857b38b`, Node v25.3.0)

- `node packages/worldgen/src/lore/wasm/build.ts --check`: PASS (**`2,991 B`** `<= 4,096 B`, `0` imports).
- `pnpm exec biome check packages/worldgen/src/lore/`: PASS (`0` errors).
- `pnpm --filter @arcward/worldgen exec vitest run --project node src/lore/wasm/wasm.test.ts src/lore/lore.test.ts src/lore/golden.test.ts`: **`3/3` (`8/8`) PASS in `814 ms`**:
  - Standalone `measureBudget` (`generateCultureGlyphs`, 50x4 rounds): **`9.36 µs` WASM vs `57.75 µs` TS (`6.17x` speedup)**, Rule-9 `10x` ceiling `< 2.0 ms` (`factor=1.00`).
  - `generateRingHistory`: **`56.90 µs -> 16.80 µs/call` (`3.39x` end-to-end speedup)** in `lore.test.ts`.
  - Parity: `0` `JSON.stringify` differences across `200` seeded cultures (`4` styles x `50`), degenerate/edge seeds (`NaN`, `-0`, `Infinity`, `-1`, `0xffffffff`, unknown style), forced TS fallback round-trip, and `1,000`-culture sweep.
- Full `@arcward/worldgen test` (Node + `chromium-isolated`, including `lore/golden.browser.test.ts`): **`86 passed | 1 skipped (87)` files, `394 passed | 1 skipped (395)` tests in `22.95 s`**.
- `node tools/check/src/cli.ts`: PASS.
- `pnpm exec turbo run typecheck lint --affected`: PASS (`8/8` packages).
- `pnpm --filter @arcward/web build`: PASS (`650 ms`).
