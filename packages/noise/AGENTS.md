# @arcward/noise

Periodic lattice noise and fractal combinations that wrap exactly round the ring.

- **Layer:** 2. May depend only on packages of a lower layer: `@arcward/rng`, `@arcward/detmath`.
- **Tasks:** `noise` (see `docs/tasks/`, and the matching GitHub issue).
- **Plan:** `docs/plan/2026-12-08-implementation-plan.md`.

## Contract

The public API is whatever `src/index.ts` exports. Nothing else in this package may be
imported by another package. Shared types belong in `@arcward/core`; change them only in
a separate `contract` pull request.

## Workbench

`pnpm wb noise` once the dev server exists (task app-shell); until then
`pnpm exec vite packages/noise/workbench` from the repo root.

## Test in under 30 seconds

```
pnpm test noise
```

or, from this folder, `pnpm vitest run`.

## Budgets

`fbm2` with 8 octaves: 150 ns per call (task `noise`). `pnpm --filter @arcward/noise bench`
prints every function; numbers in `docs/log/2026-12-08-noise.md`. See also `@arcward/core`
`budgets.ts` and plan sections 7 to 13.

## How it stays exact and fast

- Every function reduces wrapping coordinates into `[0, period)` first; the result depends
  only on the reduced coordinate, so the ring wraps bit for bit at every octave.
- Octave ranges add up: sums are normalised by all `o.octaves` octaves.
- `fbm2` and `ridged2` repeat the gradient kernel inline, and `src/hash.ts` splits rng's
  `hash2` into steps (tested equal to it). Calls in that loop cost 4x; keep it written out.
- Golden fingerprints: `golden/noise.json`, `pnpm golden:update noise`. A change there
  changes worlds and needs a reason in the PR.
- Hand-written WAT/WASM kernels live in `wasm/noise-{fractal,tile}.wat` (`pnpm --filter @arcward/noise wasm:build`
  and `wasm:check`). Every compiled `.wasm` binary stays strictly `<= 4,096 B` for synchronous
  main-thread compilation and exposes opt-in `fbm2Tile`, `ridged2Tile`, `fbm2Batch`, `ridged2Batch`,
  `fbm2Wasm`, and `ridged2Wasm` with bit-for-bit IEEE-754 parity and automatic TypeScript fallback
  when dynamic `WebAssembly.Module` is forbidden (e.g. Cloudflare `workerd`).
- Decision: `docs/decisions/2026-12-08-noise-octave-contract.md` (accepted by Paul) and
  `docs/decisions/2026-12-09-wat-wasm-for-hot-algorithms.md` (accepted by Paul).

## Do not touch

Files outside this folder, except through the task that owns them. Root files and the
lock file change only in dependency pull requests.
