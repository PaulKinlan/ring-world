# Session log — Issue #1900: `packages/render/src/sky/` WAT/WASM overview generator & mipmap pyramid builder

- **Tool / model:** `[antigravity gemini-flash-next]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/perf-render-sky-wasm`
- **Issue:** `Closes #1900`
- **Owned files:** `packages/render/src/sky/wasm/overview-kernel.wat`, `packages/render/src/sky/wasm/overview-kernel.wasm`, `packages/render/src/sky/wasm/build.ts`, `packages/render/src/sky/wasm/bytes.ts`, `packages/render/src/sky/wasm.ts`, `packages/render/src/sky/wasm.test.ts`, `packages/render/src/sky/overview.ts`, `docs/log/2026-12-09-render-sky-wasm.md`

## Implementation

- **`packages/render/src/sky/wasm/overview-kernel.wat` (`2,947 B <= 4,096 B`, 0 imports):**
  - `genOverviewRows`: Evaluates `macro` (5 octaves), `moisture` (4 octaves), and `ridge` (3 octaves) row-wise octave-by-octave in `$accumFbmRow`, hoisting row `u01`/`iy0`/`vs`, using bit-exact pow2 `invWf` multiplication when `(width & (width - 1)) === 0`, and caching the 4 horizontal lattice corners (`a`, `b-a`, `c-a`, `a-b-c+d`) across adjacent same-cell columns before shading ocean/land/alpine/snow biomes into linear-memory `RGBA8` (`u8`) albedo and `f32` height buffers.
  - `downsampleBand`: Joint horizontal power-of-2 box downsample (`factor >= 2`) for `RGBA8` albedo (`(sum + factor/2) / factor`) and finite-guarded `f64`-averaged heights converted directly to finite-clamped IEEE-754 binary16 (`$f32BitsToF16`).
  - `buildMipLevel`: SWAR `0x00ff00ff` 2-lane `i32` box filter computing 4 `RGBA8` channels simultaneously per mip texel with horizontal `pw` modulo wrap and vertical `ph - 1` clamp.
- **`packages/render/src/sky/wasm.ts` & `packages/render/src/sky/overview.ts`:**
  - Synchronous `new WebAssembly.Module` compilation from `SKY_OVERVIEW_WASM_B64`, cached typed-array views with dynamic `memory.grow`, bounded `MAX_CHUNK_TEXELS = 262_144` row chunking, and transparent fallback to exported `*Ts` reference implementations (`generateStandInOverviewTs`, `prepareOverviewBandTs`, `buildAlbedoMipLevelsTs`) when Wasm instantiation is disallowed (`workerd`/CSP) or memory grows fail. Keeps `factor <= 1` band preparation on the zero-copy TS `float32ToFloat16` path (avoiding a redundant `f32` copy).
- **`packages/render/src/sky/wasm.test.ts`:**
  - Verifies `.wasm` magic bytes, `<= 4,096 B` limit (`2,947 B`), zero imports, disk parity, gated `wat2wasm` (`build.ts --check`), bit-exact `RGBA8` + `Int32Array` `f32`/`f16` parity across all 5 presets (`great`, `orbital`, `tuned`, `small`, `bishop`), odd & multi-chunk widths (`137x17`, `4096x70`), NaN/Inf/truncated-buffer guards, `workerd` fallback, and Rule-9 `measureBudget` (`10x` constant CI ceiling).

## Benchmarks (Node v25.3.0, bit-exact `0` byte & `0` ULP diff vs TS reference)

| Operation | WASM (p50 / p95 ms) | TS (p50 / p95 ms) | Speedup (p50 / p95) |
| --- | --- | --- | --- |
| `generateStandInOverview(2048x64)` | `6.173 / 6.460` | `17.791 / 18.042` | **`2.88x / 2.79x`** |
| `generateStandInOverview(16384x64)` | `46.194 / 46.400` | `129.861 / 131.948` | **`2.81x / 2.84x`** |
| `prepareOverviewBand(2048x64 -> 512, f=4)` | `0.185 / 0.206` | `0.607 / 1.343` | **`3.29x / 6.53x`** |
| `prepareOverviewBand(16384x64 -> 4096, f=4)` | `1.569 / 1.920` | `4.089 / 6.143` | **`2.61x / 3.20x`** |
| `buildAlbedoMipLevels(2048x64, 11 mips)` | `0.117 / 0.137` | `0.321 / 0.548` | **`2.74x / 4.00x`** |

## Verification

- `node packages/render/src/sky/wasm/build.ts --check`: `overview-kernel.wasm: 2947 bytes (<= 4096)` PASS
- `pnpm exec biome check packages/render/src/sky/ docs/log/2026-12-09-render-sky-wasm.md`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/render exec tsc --noEmit -p tsconfig.json`
- `pnpm --filter @arcward/render exec vitest run --project node`
- `pnpm --filter @arcward/web run build`
- `pnpm turbo run typecheck lint --affected`
