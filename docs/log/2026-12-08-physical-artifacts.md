# Log — Physical world artifacts v1 (`#194` PR 1/2: deterministic sim + procedural wind chimes)

- **Date:** 2026-12-08
- **Tool / Model:** `antigravity hydrogen-l-tf-xhigh`
- **Issue:** `#194` (`docs/tasks/physical-artifacts.md`)
- **Scope (PR 1/2):** `packages/sim/src/artifacts/**`, `packages/sim/src/index.ts`, `packages/audio/src/chimes/**`, `packages/audio/src/index.ts`, `docs/log/2026-12-08-physical-artifacts.md`

## Plan

1. Write TDD unit tests first in `packages/sim/src/artifacts/artifacts.test.ts` covering closed vocabulary validation (`CairnPhrase`, `CHIME_SCALES`, `CHIME_MATERIALS`), protected-zone exclusion across `s = 0`, deterministic RK2 river bottle advection + wrapping + `'beached'` transitions + bounded catch-up, audible chime spatial pan/attenuation queries, atomic `importSnapshot`, and idle/active micro-benchmarks.
2. Implement `packages/sim/src/artifacts/{types,advect,log,state,system}.ts` (system `order: 216`, behind `?flags=physical-artifacts`, zero allocations when idle) and additive exports in `packages/sim/src/index.ts`.
3. Write TDD unit + browser worklet tests in `packages/audio/src/chimes/` covering lock-free `SharedArrayBuffer` seqlock transport (`readChimeParams`/`writeChimeParams`), deterministic 5-tube `scaleFrequenciesHz`, zero-allocation `ChimeVoice` modal resonator synthesis (4 scales × 4 materials, exact silence at `gain === 0` or `windStrength < 0.03`, peak ceiling `<= 0.5`), stereo panning / mono collapse, idempotent `processorerror` teardown, and `< 0.15 ms` per 128-frame quantum.
4. Implement `packages/audio/src/chimes/{params,shared,protocol,voice,worklet,start}.ts` and additive exports in `packages/audio/src/index.ts`.
