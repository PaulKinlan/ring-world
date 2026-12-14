# 2026-12-14 — fix(audio): wat2wasm flag compatibility for WABT 1.0.34+ (#6073)

- **Issue:** `#6073` (`found`, `bug`, `size-S`): `packages/audio/src/dsp-wasm/wat-build.ts` unconditionally passes `--disable-relaxed-simd` to `wat2wasm`, causing 13 `@arcward/audio` Node test files to fail on hosts running WABT `1.0.34` (such as `/usr/bin/wat2wasm` on Ubuntu 24.04), which predates Relaxed SIMD and rejects the flag.
- **Branch:** `antigravity/fix-6073-wat2wasm-compat`
- **Owner / Tool:** `antigravity` (`gemini-4-hydrogen`)

## Investigation

1. Verified across all 16 `@arcward/audio` WAT/WASM kernels that compiling with `wat2wasm` (`1.0.42`) with `--disable-relaxed-simd` and without `--disable-relaxed-simd` produces byte-for-byte identical `.wasm` binaries.
2. Verified `wat-build.ts` is the only file in the workspace passing `--disable-relaxed-simd` to `wat2wasm`.

## Planned Changes

- Update `packages/audio/src/dsp-wasm/wat-build.ts`:
  - Probe `wat2wasm --help` (cached per binary path) and pass `--disable-relaxed-simd` only when the installed `wat2wasm` supports it (WABT `1.0.36+` / `1.0.42`), omitting it on older WABT releases such as `1.0.34` that predate Relaxed SIMD.
  - Extend `resolveWat2Wasm()` to honor `ARCWARD_WAT2WASM` overrides and `/usr/local/bin/wat2wasm` + `/usr/bin/wat2wasm` fallbacks consistently with worldgen/render `build.ts` helpers.
- Add deterministic unit tests in `packages/audio/src/dsp-wasm/wat-build.test.ts` covering:
  - `1.0.34`-style `--help` output vs `1.0.36+` / `1.0.42` `--help` output flag detection and per-binary caching.
  - End-to-end `runWatBuild(..., { argv: ['--check'] })` execution with mocked `1.0.34` (fails if `--disable-relaxed-simd` is passed) and `1.0.42` (requires `--disable-relaxed-simd`) binaries via `ARCWARD_WAT2WASM`, verifying byte-for-byte parity with committed `.wasm` and `bytes.ts`.

## Verification

- Pending implementation and strict check runs.
