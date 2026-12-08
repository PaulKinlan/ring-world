# @arcward/detmath

Deterministic maths (sin, cos, exp, log, atan2, pow) built only from exactly specified operations.

- **Layer:** 1. May depend only on packages of a lower layer: none.
- **Tasks:** `detmath` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Test in under 30 seconds

```
pnpm test detmath
```

or, from this folder, `pnpm vitest run`.

## Budgets

See `@arcward/core` `budgets.ts` and plan sections 7 to 13. Record measurements in your
log file.

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.

## Golden vectors and benchmarks

- `golden/vectors.json` pins the output bits of every function (plan section 3). If you
  change maths on purpose, run `pnpm golden:update` and say why in the pull request.
- New inputs or references: `python3 golden/reference.py` (needs `pip install mpmath`),
  then `pnpm golden:update`.
- `pnpm bench` (Chromium, held to 3x of `Math.*`) and `pnpm bench:node` (plain Node).
  Browser runs need Chromium: set `ARCWARD_CHROMIUM` if Playwright's download is missing.
- Transcendental functions run in WebAssembly (`wasm/*.wat` -> `wasm/*.wasm` + `src/wasm/bytes.ts`,
  decision `2026-12-08-detmath-webassembly`). Every `.wasm` module stays `<= 4,096` bytes so
  synchronous instantiation works on browser main threads, workers, and Node. After editing
  any `.wat` file, run `pnpm --filter @arcward/detmath wasm:build` (requires `wat2wasm` from
  `wabt`) and verify with `pnpm --filter @arcward/detmath wasm:check`. The TypeScript fdlibm
  files in `src/` remain as the reference tested bit-for-bit against Wasm in `src/wasm.test.ts`.
- Only exactly specified operations in `src/` (no `Math.sin`, `**` and so on);
  `pnpm check` enforces it. Tests and benches may use `Math.*` to compare.
