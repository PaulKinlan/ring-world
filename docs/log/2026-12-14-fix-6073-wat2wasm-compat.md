# 2026-12-14 — fix(audio): wat2wasm flag compatibility for WABT 1.0.34+ (#6073)

- **Issue:** `#6073` (`found`, `bug`, `size-S`): `packages/audio/src/dsp-wasm/wat-build.ts` unconditionally passes `--disable-relaxed-simd` to `wat2wasm`, causing 13 `@arcward/audio` Node test files to fail on hosts running WABT `1.0.34` (such as `/usr/bin/wat2wasm` on Ubuntu 24.04), which predates Relaxed SIMD and rejects the flag.
- **Branch:** `antigravity/fix-6073-wat2wasm-compat`
- **Owner / Tool:** `antigravity` (`gemini-4-hydrogen`)

## Investigation

1. Verified across all 16 `@arcward/audio` WAT/WASM kernels that compiling with `wat2wasm` (`1.0.42`) with `--disable-relaxed-simd` and without `--disable-relaxed-simd` produces byte-for-byte identical `.wasm` binaries.
2. Verified `packages/audio/src/dsp-wasm/wat-build.ts` is the only file in the workspace passing `--disable-relaxed-simd` to `wat2wasm`.

## Changes

- `packages/audio/src/dsp-wasm/wat-build.ts`:
  - Added `helpMentionsWatFlag`, `supportsDisableRelaxedSimd`, and `buildWatCompileArgs`: probes `wat2wasm --help` once per binary path (`PATH`-aware for bare `wat2wasm` commands, cached in-process) and passes `--disable-relaxed-simd` only when advertised in `--help` (WABT `1.0.36+` / `1.0.42`), omitting it on older WABT releases such as `1.0.34` that predate Relaxed SIMD.
  - Updated `resolveWat2Wasm()` to honor `ARCWARD_WAT2WASM` overrides and `/usr/local/bin/wat2wasm` + `/usr/bin/wat2wasm` fallbacks alongside `wat2wasm` and `/opt/homebrew/bin/wat2wasm`.
- `packages/audio/src/dsp-wasm/wat-build.test.ts`:
  - Added deterministic unit tests for `helpMentionsWatFlag`, cached capability detection across `1.0.34`-style and `1.0.42`-style `--help` shims, and end-to-end `runWatBuild(..., { argv: ['--check'] })` compilation parity under both `1.0.34` (fails if `--disable-relaxed-simd` is passed) and `1.0.42` (requires `--disable-relaxed-simd`), plus absent-`wat2wasm` artifact checking.

## Verification

- Simulated WABT `1.0.34` `PATH` shim (`wat2wasm --version` = `1.0.34`, rejects `--disable-relaxed-simd`): `pnpm --filter @arcward/audio test:node` passed `102/102` files, `599/599` tests.
- Stage 1 off-GPU `pnpm check --strict --browser=none` and Stage 2 full Chromium `pnpm check --strict` results recorded on the PR.
