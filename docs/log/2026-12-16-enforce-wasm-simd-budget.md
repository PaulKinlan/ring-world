# 2026-12-16 — Enforce 100% Fixed-Width WASM SIMD + Bounded Linear Memory in `@arcward/tool-check` (`#6818`, `Refs #5376`)

## Summary

Locked in **100% Fixed-Width 128-bit `v128` WASM SIMD** and **bounded linear memory (`flags & 0x01`, `initial <= max <= 4,096` pages)** across all runtime and tooling `.wasm` kernels under `packages/` and `tools/` inside `tools/check/src/wasm-budget.ts`:

- Added frozen `SCALAR_ONLY_WASM_ALLOWLIST` in `tools/check/src/wasm-budget.ts` (`597/600` LOC) containing strictly the 4 deterministic scalar reference libm modules:
  - `packages/detmath/wasm/detmath-elem.wasm`
  - `packages/detmath/wasm/detmath-pow.wasm`
  - `packages/detmath/wasm/detmath-rempio2.wasm`
  - `packages/detmath/wasm/detmath-trig.wasm`
- Expanded `checkWasmBudget` default `scanDirs` to `['packages', 'tools']` (covering all `148` `packages/` binaries and `2` `tools/models/src/sculpt/wasm/*.wasm` binaries = `150` binaries, `146/146` SIMD modules outside the 4 `detmath` reference files).
- Enforced:
  - Fixed-Width `v128` SIMD (`simdScan.hasFixedWidthSimd === true`) for every `.wasm` outside `SCALAR_ONLY_WASM_ALLOWLIST`.
  - Section `5` (Memory) bounds via `scanWasmDefinedMemories(bytes)`: every declared linear memory must specify `(flags & 0x01) !== 0` with `initial <= max <= MAX_WASM_MEMORY_PAGES` (`4096`).
  - Existing deterministic-package Relaxed-SIMD ban (`0xfd 0x100..0x114` and `.wat` mnemonics) and `<= 4,096 B` / sibling `.wat` / zero-import checks preserved.
- Added `tools/check/src/wasm-budget.test.ts` covering live-repo `packages/` + `tools/` verification (`>= 150` `.wasm` files), non-allowlisted scalar rejection (`packages/` & `tools/`), allowlisted `detmath-elem.wasm` acceptance, unbounded `(memory 1)` rejection, inverted `max < initial` rejection, oversized `max > 4096` rejection, and bounded Fixed-Width SIMD `(memory 1 16)` acceptance.
- Updated `tools/check/src/wasm-and-dom.test.ts` so `good.wasm` and `packages/render/src/wasm/opt.wasm` satisfy the new Fixed-Width SIMD + bounded memory guards while isolating the non-deterministic-package Relaxed-SIMD test.

## Verification (`0` Chromium)

- `pnpm --filter @arcward/tool-check exec biome check src/wasm-budget.ts src/wasm-budget.test.ts src/wasm-and-dom.test.ts`: PASS
- `pnpm --filter @arcward/tool-check typecheck`: PASS
- `pnpm --filter @arcward/tool-check test`: PASS (`33/33` files, `237/237` tests)
- `node tools/check/src/cli.ts`: PASS (`24/24` repo checks including `wasm-budget` & `wasm-bounds`)
- Stage-1 off-GPU `pnpm check --strict --browser=none`: recorded in PR #comment below before opening Draft PR.
