# 2026-12-08 — `sim-ring-thermals` PR 1/2 (`packages/sim/src/thermals/**`)

**Agent:** `[antigravity hydrogen-l-tf-xhigh]` (continuing on `gemini-4-neon-xhigh` per `[quota] 14%` warning)
**Refs:** `#173` (M2 wave 14 — behind `?flags=ring-thermals`)

## Scope (PR 1/2)
- `packages/sim/src/thermals/{types,tuning,field,glide,state,system,thermals.test}.ts`
- `packages/sim/src/index.ts` (additive re-exports only)
- Zero edits to `@arcward/core`, `pnpm-lock.yaml`, `packages/sim/src/player/**`, or `packages/sim/src/craft/**`.

## Status
- Claimed PR 1/2 on `#173`; implementing deterministic ring thermal field (`terminator`, builder `spire`, `rim-cascade` / `waterfall` mist), pure MV2 glider step with rotating-frame Coriolis & apparent-gravity unloading, and `thermals` auto-discovered sim system (`order: 125`) with failing-first tests.
