# 2026-12-15 — Fix audio WASM count in `biome-voices.bench.ts` (`#6531`)

- **Who:** `[antigravity light]`
- **Scope:** `packages/audio/src/biome-voices.bench.ts` (one line), this log.
- **Base:** `origin/main@79c236e36`.

## Problem

`pnpm --filter @arcward/tool-bench run bench:logic` exited `1` on `main`: `31/32` suites passed and
`packages/audio/src/biome-voices.bench.ts` failed with `expected [ …(16) ] to have a length of 17 but
got 16` at line 1337. `40c0c8887` (`#6454`) removed
`packages/audio/src/unified-worklet/wasm/unified-worklet-kernel.wasm` and updated the voice table, but
left the hard-coded count at `17`.

## Change

`expect(discovered).toHaveLength(17)` -> `toHaveLength(16)`. The next line,
`expect(registered).toEqual(discovered)`, still checks that every checked-in `.wasm` under
`packages/audio/src/` has a registered voice. The count stays hard-coded on purpose, so adding or removing a
kernel means changing this line on purpose.

## Checks

- `git ls-files 'packages/audio/src/**/*.wasm' | wc -l` -> `16`; `find packages/audio/src -name '*.wasm' | wc -l` -> `16`.
- Bench and `pnpm check --strict --browser=none` results are recorded on the pull request.
