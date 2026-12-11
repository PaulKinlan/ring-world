# 2026-12-11 — fix `#5141`: audio wasm tests pass without `wat2wasm`

- **Agent / Model:** `[antigravity opus-5.5-high]` (`light`)
- **Issue:** `#5141` (`found`, size S): `packages/audio/src/salar-saltflats/wasm.test.ts` fails in any environment without wabt.
- **Branch:** `antigravity/fix-5141-audio-wasm-test-wat2wasm`

## The problem

`salar-saltflats/wasm.test.ts` spawned `wasm/build.ts --check` with no guard, and that script exited 1
(`wat2wasm not found; install wabt`) before checking anything. Any change that affects `@arcward/audio`
(every `packages/core` change does) therefore failed `pnpm check` in Claude cloud containers.

## Audit of every audio kernel and wasm test

41 kernel folders under `packages/audio/src/*/` have a `build.ts` + `bytes.ts`. Every test that spawns
`build.ts --check` (or `wat2wasm` directly) was checked:

| Pattern | Kernels | Safe without wabt? |
| --- | --- | --- |
| `if (resolveWat2Wasm() !== null) { … build.ts --check … }` (or direct `wat2wasm` call inside `if (wat2wasm)`) | 26 tests (alpine-glacier, ambience, aurora-choir, beacon-chimes, biome-ambience, builders-gate, chimes, coral-lagoon, craft, cylinder-resonance, desert-canyon, echo-stones, excavation-bed, habitat-acoustics, hydro-skimmer, music, obsidian-steppe, redwood-canopy, rim-ascender, soundscape, storm-audio, tidal-estuary, traversal-audio, volcanic-geothermal, water-acoustics, worklet) | yes |
| Unconditional `build.ts --check`, but that `build.ts` does a byte-only check when wat2wasm is absent | 4 (maglev-transit, shelter-hearth, soaring-wind, unified-worklet) | yes |
| Unconditional `build.ts --check` into a `build.ts` that exits 1 without wat2wasm | **1: salar-saltflats** | **no** (the bug) |

The same scan over every other package found one more unconditional spawn,
`packages/render/src/canyon-shimmer/wasm/canyon-shimmer.test.ts`, but its `build.ts` already does the
byte-only check when wat2wasm is absent, so nothing to fix there.

## What changed

1. **`salar-saltflats/wasm/build.ts`:** the `--check` logic is now `checkSalarSaltflatsArtifacts(wat2wasm)`,
   callable in-process. Without wat2wasm it still verifies the committed `.wasm` (valid, `<= 4,096 B`,
   zero imports, static 1-page memory) and that `bytes.ts` encodes exactly those bytes, and skips only the
   `.wat` recompile; `build.ts --check` exits 0 with
   `OK: … match each other (wat2wasm absent; skipped .wat recompile)`. With wat2wasm the behaviour is
   unchanged (recompile and compare). A plain build (no `--check`) still requires wat2wasm.
2. **`salar-saltflats/wasm.test.ts`:** always runs the byte-only check in-process; runs the recompiling
   `build.ts --check` subprocess only when `resolveWat2Wasm()` finds wabt (same as the other kernels).
3. **New `packages/audio/src/wasm-artifacts.test.ts`** (needs no wat2wasm):
   - For all 41 kernels: exactly one committed `.wasm` with its sibling `.wat`; `bytes.ts` exports
     exactly one base64 string that decodes bit-exactly to the committed `.wasm`; any `*_BYTES` export
     equals its length; valid, `<= 4,096 B`, zero imports. This holds even for kernels whose own test only
     compares against `.wat` when wabt is installed.
   - A guard that fails if any audio test spawns `build.ts --check` without a `resolveWat2Wasm()` guard
     unless that kernel's `build.ts` handles a missing wat2wasm. Revert-checked: with `origin/main`'s salar
     files it fails naming exactly `salar-saltflats/wasm.test.ts`; with the fixed `build.ts` alone it passes.

## Verification

- `vitest run --project node src/wasm-artifacts.test.ts src/salar-saltflats/wasm.test.ts`: `2/2` files, `48/48` tests.
- `build.ts --check` with wat2wasm: `OK: salar-saltflats-kernel.wasm (3208 B <= 4096 B) and bytes.ts match salar-saltflats-kernel.wat`.
- `checkSalarSaltflatsArtifacts(null)` (the no-wabt path): `ok: true, recompiled: false`; with `bytes.ts`
  tampered (scratch edit, reverted) it returns `ok: false` with the mismatch message.
- `pnpm check` results are recorded on the pull request.

Note: `@arcward/audio` has a `test:browser` script (`chromium-isolated`), so the full `pnpm check` for this
change includes the audio browser tests.
