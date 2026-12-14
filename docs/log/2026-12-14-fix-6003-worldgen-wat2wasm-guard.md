# 2026-12-14 — Fix: worldgen hull and ecology-init `build.ts --check` without `wat2wasm` (#6003)

**Owner:** `[antigravity opus-5.5-high]`
**Issue:** #6003 (`found`, `bug`, `size-S`)
**Branch:** `antigravity/fix-6003-worldgen-wat2wasm-guard`

## Problem

Decision `2026-12-08-detmath-wasm-toolchain` says `pnpm check` needs no native compiler.
`build.ts --check` recompiles `.wat` only when `wat2wasm` is present. Two worldgen scripts broke
that rule: `packages/worldgen/src/hull/wasm/build.ts` and
`packages/worldgen/src/ecology/init-wasm/build.ts`.

- **What they did:** `resolveWat2Wasm()` threw when `wat2wasm` was missing.
- **Why it broke the check:** their `wasm.test.ts` call `build.ts --check` without a guard, so the
  worldgen Node tests failed on any host without wabt.

## Fix

Both scripts now follow the pattern in `ecology/migration-wasm/build.ts`, plus one stronger
check:

- `resolveWat2Wasm()` returns `null` instead of throwing.
- **`--check` without `wat2wasm`:** it checks the committed `.wasm` with the same rules a fresh
  build gets: `WebAssembly.validate`, at most 4,096 B, and 0 imports. It then checks that the
  committed `bytes.ts` is exactly `renderTs(committed .wasm)`. Only the `.wat` recompile is
  skipped, and the output says so (`wat2wasm absent, .wat not recompiled`).
- **A rebuild (no `--check`) without `wat2wasm`:** it exits 1 with the wabt install hint and
  writes nothing.
- **With `wat2wasm` present:** behaviour is unchanged. It compiles and byte-compares both
  `.wasm` and `bytes.ts`. The budget checks moved into `assertKernelBudget()`, shared by both
  paths.
- **`ARCWARD_WAT2WASM`:** when set, it names the only compiler to try. Tests set it to a path
  that does not exist, to simulate a host without wabt. Without it, the candidates are the same
  as before (`wat2wasm` on `PATH`, then `/opt/homebrew/bin/wat2wasm`).

## Tests

Each of `hull/wasm/wasm.test.ts` and `ecology/init-wasm/wasm.test.ts` gains a test that runs
`build.ts --check` with `ARCWARD_WAT2WASM` pointing at a missing binary. The test expects:

- the check to pass and say `wat2wasm absent`;
- a rebuild without the compiler to fail.

The existing `--check` tests still run the full recompile on hosts that have wabt.

Checked by hand on this machine (wabt installed):

- `--check` with the compiler: passes. Hull is 4,053 B; ecology-init is 3,843 B.
- `--check` with `ARCWARD_WAT2WASM=/nope`: passes, and says `wat2wasm absent`.
- A rebuild with `ARCWARD_WAT2WASM=/nope`: exits 1 and leaves the tree clean.
- A tampered `bytes.ts` with no compiler: `--check` exits 1 with `Mismatch: ... does not encode the
  committed hull-kernel.wasm`. The file was restored afterwards.
- `vitest --project node src/hull/wasm src/ecology/init-wasm`: 12/12 pass.

## Not changed

About 40 other worldgen `build.ts` scripts still throw in `resolveWat2Wasm()` when `wat2wasm` is
missing. This includes `caves`, `climate` and `context`, which the issue mentions. None of their
tests run `--check` without a guard, so they do not break `pnpm check`. They fail only when someone
runs them by hand without wabt, which is what they should do when asked to rebuild.

Bringing every script onto one shared helper would be a wider refactor across many owners'
folders. It is left out of this `size-S` fix.

`pnpm check` results are recorded on the pull request.
