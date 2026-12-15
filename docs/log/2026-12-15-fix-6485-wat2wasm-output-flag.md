# Session Log: Portable `wat2wasm --output=-` Flag in Soundscape WASM Test (`#6485`)

- **Date:** 2026-12-15
- **Issue:** #6485 (`found,bug,size-S`)
- **Branch:** `antigravity/fix-6485-wat2wasm-output-flag`

## Root Cause

`packages/audio/src/soundscape/wasm/wasm.test.ts` invoked `wat2wasm` with `['soundscape-kernel.wat', '-o', '-']`. Linux `wabt` `wat2wasm 1.0.34` rejects `-o -` with `option -o requires argument`, whereas `--output=-` is accepted on both Linux `wat2wasm 1.0.34` and macOS `wabt`. A repo-wide scan confirmed `packages/audio/src/soundscape/wasm/wasm.test.ts:350` was the sole `wat2wasm` `-o -` invocation.

## Changes

- Updated `packages/audio/src/soundscape/wasm/wasm.test.ts` line 350 to pass `[voiceWatPath, '--output=-']`.

## Verification

- Confirmed `wat2wasm packages/audio/src/soundscape/wasm/soundscape-kernel.wat --output=-` emits all `3487` bytes identically (`cmp -s`) to `-o -` on macOS.
- Stage 1 `CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none` run on pushed head.
