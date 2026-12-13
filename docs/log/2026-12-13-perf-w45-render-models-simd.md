# 2026-12-13 — `render/models` v128 SIMD upgrades (`#5878` Part 2)

- **Owner:** `[antigravity gemini-flash-next]` (`Refs #5878`)
- **Scope:** `packages/render/src/models/glb-wasm/**`, `packages/render/src/models/wasm/**`, `packages/render/src/models/{glb-wasm,wasm}.{ts,test.ts}`, and this log file.

## Verified `glb-kernel.wat` -> `v128` SIMD

- **Compiled binary:** `3,438 B` (`<= 4,096 B` cap, bounded `(memory 16 16)`, `0` imports, Fixed-Width `v128` SIMD only, `0` Relaxed-SIMD opcodes).
- **Build & verification:**
  - `node packages/render/src/models/glb-wasm/build.ts --check` passed (`3438 bytes`).
  - `vitest run --project node src/models/glb-wasm.test.ts src/models/glb-decoder.test.ts`: `2` test files (`11` tests) passed (`0-ulp` bit-exact parity across every committed `assets/models/*.glb`).
- **Paired `ABBA` IQR benchmark (`node`):**
  - `deinterleave_and_bounds` (`9,882` verts): `29.90 us [29.52..30.22]` -> `12.52 us [12.28..12.76]` (**`2.39x`**)
  - `scan_tight_bounds` (`40,000` verts): `82.08 us [80.50..83.62]` -> `38.50 us [37.94..39.23]` (**`2.13x`**)
  - `verify_u16_indices` (`120,000` idx): `24.65 us [24.49..25.14]` -> `7.47 us [7.36..7.54]` (**`3.30x`**)
  - `verify_u32_indices` (`120,000` idx): `31.14 us [30.86..31.54]` -> `14.89 us [14.54..15.12]` (**`2.09x`**)

## In Progress: `cull-pack-kernel.wat` (`v128` SIMD)

- Prototyping 4-instance `v128` SIMD `pass1_cull_count` + stream-compacted crossfade pass + `v128` `pass2_pack` within `<= 4,096 B` and `>= 2x` non-overlapping IQR speedup.
