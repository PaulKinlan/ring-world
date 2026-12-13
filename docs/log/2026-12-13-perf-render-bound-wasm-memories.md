# 2026-12-13: Bound WASM Linear Memories and Hill-Climb Hot Render Kernels (#5830)

## Summary

Bounded all 13 previously unbounded WebAssembly linear memories under `packages/render/src/**` (`13 -> 0` unbounded out of `29` `.wasm` modules, keeping total initial pages at `167`), added matching fail-closed `MAX_WASM_MEMORY_BYTES` guards to the 4 unguarded dynamic-growth TS wrappers (`digging` already guarded at `256 MiB`), added unit tests for linear-memory caps and fail-closed fallbacks across all 13 WASM test files, and hill-climbed `fauna/wasm/batch-kernel.wat` and `digging/wasm/surface-nets.wat` with bit-exact parity.

Also filed unassigned follow-up `#5851` for the out-of-scope stale assertion `expect(unboundedCount).toBe(15)` at `packages/render/src/particles-and-wildlife.bench.ts:176` (`13` on `main` `2ea679e18`, `0` after this change).

## Linear Memory Bounds (`29` total `.wasm` modules, `0` unbounded)

### 8 Static Fixed-Page Kernels (`(memory ... N N)`)

| Module | Old `(memory)` | New `(memory)` | Max Cap | Binary Bytes | Test Coverage |
| --- | --- | --- | --- | --- | --- |
| `atmosphere/wasm/lut-kernel.wat` | `12` | `12 12` | `768 KiB` | `1,573 B` | `atmosphere/wasm/lut.test.ts` (`mem.grow(1)` throws `RangeError`) |
| `building/wasm/building-kernel.wat` | `16` | `16 16` | `1 MiB` | `2,987 B` | `building/wasm.test.ts` (`mem.grow(1)` throws `RangeError`) |
| `craft/wasm/particles-kernel.wat` | `1` | `1 1` | `64 KiB` | `4,068 B` | `craft/wasm.test.ts` (`memory.grow(1)` throws `RangeError`) |
| `terrain/cache-wasm/cache-kernel.wat` | `5` | `5 5` | `320 KiB` | `4,059 B` | `terrain/cache-wasm.test.ts` (`mem.grow(1)` throws `RangeError`) |
| `terrain/synthetic-wasm/synthetic-kernel.wat` | `1` | `1 1` | `64 KiB` | `2,222 B` | `terrain/synthetic-wasm.test.ts` (`mem.grow(1)` throws `RangeError`) |
| `water/wasm/tiles-kernel.wat` | `8` | `8 8` | `512 KiB` | `2,578 B` | `water/wasm.test.ts` (`mem.grow(1)` throws `RangeError`) |
| `waterfalls/wasm/mist-kernel.wat` | `4` | `4 4` | `256 KiB` | `2,495 B` | `waterfalls/wasm.test.ts` (`mem.grow(1)` throws `RangeError`) |
| `waterfalls/wasm/waterfalls-kernel.wat` | `2` | `2 2` | `128 KiB` | `3,193 B` | `waterfalls/wasm/waterfalls.test.ts` (`mem.grow(1)` throws `RangeError`) |

### 5 Dynamic-Growth Kernels (`(memory ... N M)` + Fail-Closed TS `MAX_WASM_MEMORY_BYTES`)

| Module | Old `(memory)` | New `(memory)` | Max Cap | Binary Bytes | TS Guard / Fallback |
| --- | --- | --- | --- | --- | --- |
| `atmosphere-hifi/wasm/luts-kernel.wat` | `6` | `6 256` | `16 MiB` | `3,957 B` | `atmosphere-hifi/wasm/index.ts` (`256 * 65536` safe-int cap) |
| `sky/wasm/overview-kernel.wat` | `1` | `1 512` | `32 MiB` | `2,949 B` | `sky/wasm.ts` (`MAX_SINGLE_BAND_BYTES` inside `ensureMemory`) |
| `digging/wasm/surface-nets.wat` | `1` | `1 4096` | `256 MiB` | `4,079 B` | `digging/wasm/runtime.ts` (existing `256 MiB` cap) |
| `fauna/wasm/batch-kernel.wat` | `4` | `4 512` | `32 MiB` | `1,631 B` | `fauna/wasm.ts` (`512 * 65536` safe-int cap) |
| `trees/wasm/trees-kernel.wat` | `4` | `4 512` | `32 MiB` | `3,411 B` | `trees/wasm.ts` (`512 * 65536` safe-int cap) |

## Kernel Hill-Climb Measurements

### 1. `fauna/wasm/batch-kernel.wat` (`1,605 B` -> `1,631 B`, `<= 4,096 B`)

- Changes kept:
  - Inlined `$is_finite_f64`, `$is_finite_f32`, and `$fmod_f64` inside `pack_fauna`.
  - Hoisted loop-invariant negations (`$negHalfCirc`, `$negHalfTiles`), sequentially incremented candidate cursor `$cBase`, and cached element offsets (`$off4`, `$off8`) and bucket address `$addr`.
  - Ordered Pass 1 culling to reject invalid / out-of-corridor `du` before `ts0`/`rawS` loads and seam-wrap math, and to reject `ds^2 + du^2 > maxDistSq` or behind-camera `behindPad` before loading `hPtr[i]`.
  - Packed `(spIdx << 3) | planId` into candidate `+4` in Pass 1 so Pass 2 skips reloading `spIdPtr[i]`, and copied consecutive species albedo/accent floats via `i64` loads/stores.
- Paired pure-WASM ABBA (`2,048` fauna fixture, 60 rounds x 250 reps):
  - Early-cull + inline (`F4`, `1,644 B`): `11.51 us` baseline median -> `7.50 us` (`-34.8%`).
  - Plus packed `spIdx` + `i64` species copies (`F5`, `1,631 B`): `8.02 us` (`F4`) -> `7.67 us` (`-4.4%` additional; bit-exact across `10,624` output floats).
- End-to-end Vitest `measureBudget` (`src/fauna/wasm.test.ts`, `pack 2048 fauna`, `packed=1079`):
  - Before: `raw=0.0330 ms norm=0.0330 ms`
  - After: `raw=0.0238 ms norm=0.0238 ms` (`-27.9%` vs `0.35 ms` budget)

### 2. `digging/wasm/surface-nets.wat` (`4,089 B` -> `4,079 B`, `-10 B`, `<= 4,096 B`)

- Changes kept:
  - Cached `inf`/`-inf`/`0.0`/`1.0` constants in locals and hoisted material row pointers (`$m0`, `$m1`) in `$emit_cell_vertex`.
  - Extended 64-bit SWAR fast-skip in `pass1` (`loop_s_i8`) to support `negativeSolid` polarity (`signI32 = -1`) using exact bytewise empty detection `((w - 0x0101010101010101) | w) & 0x8080808080808080 === 0` and all-negative solid detection.
  - Replaced `$cell_at` calls in `pass2` with precomputed row byte pointers (`$cHmUm`, `$cHmU`, `$cHUm`, `$cHU`) and cell byte offsets (`$csB`, `$csmB`), and inlined `$is_finite` in edge interpolation and `$push_tri`.
- Paired pure-WASM ABBA (`32^3` noisy Int8 chunk, 50 rounds x 8 reps):
  - `signI32 = -1` (`negativeSolid`): `239.63 us` -> `159.76 us` (`+33.3%`, bit-exact `2,202` verts / `12,378` indices).
  - `signI32 = +1` (`positiveSolid`): `192.24 us` -> `186.60 us` (`+2.9%`, bit-exact `2,210` verts / `12,402` indices).
  - Additional edge-pattern parity verified bit-exact across `-128 / -1 / 0 / +1 / +127` corner transitions at all 8 byte alignments in both polarities.
- End-to-end Vitest `measureBudget` (`src/digging/surface-nets.test.ts`, `32^3 noisy chunk`):
  - Before: `best=0.274 ms, 0.217 ms` normalised
  - After: `best=0.192 ms, 0.192 ms` normalised (`budget 2 ms`)

### 3. `craft/wasm/particles-kernel.wat` (`4,068 B`)

- Tested hoisting `invAspect` and dropping the redundant loop guard (`4,072 B`); paired ABBA showed `0.38 us` vs `0.38 us` (`+1.1%`, noise floor). Reverted cleanly; kept only the `(memory (export "memory") 1 1)` static bound (`0.69 us` normalised per frame vs `50 us` budget in `src/craft/wasm.test.ts`).

## Checks

- Rebuilt and ran `--check` on all 12 WASM build scripts; audited all `29` `.wasm` modules (`totalPages=167`, `unbounded=0`, all `<= 4,096 B`).
- Ran all 13 WASM unit test suites (`env -u CI pnpm --filter @arcward/render exec vitest run --project node ...`): `13/13` files, `83/83` tests passed in `2.85 s`.
