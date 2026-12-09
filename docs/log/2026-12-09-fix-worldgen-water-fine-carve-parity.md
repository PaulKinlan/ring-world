# 2026-12-09 — Fix `water/fine/carve.ts` `dsqrt` parity & `dhypot` overflow fallback (`#2230` follow-up)

- **Tool & model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/fix-worldgen-water-fine-carve-parity`
- **Ref:** `Refs #1644`
- **Conflict guard:** Touches only `packages/worldgen/src/water/fine/carve.ts`, `packages/worldgen/src/water/fine/wasm/wasm.test.ts`, and this log (`0` edits to `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`).

## Change made

- **`packages/worldgen/src/water/fine/carve.ts`:** Replaced unconditional `dhypot(bx - ax, by - ay)` at line 281 with `const dx = bx - ax; const dy = by - ay; const d2 = dx * dx + dy * dy; const len = Number.isFinite(d2) ? dsqrt(d2) : dhypot(dx, dy);`, restoring bit-exact `dsqrt(dx * dx + dy * dy)` parity on all finite crossings while keeping `dhypot` overflow protection when `dx * dx + dy * dy` overflows to `+Infinity`.
- **`packages/worldgen/src/water/fine/wasm/wasm.test.ts`:** Added regression tests verifying bit-exact `prepareSubLattice` vs `prepareSubLatticeTs` parity on oblique crossings and finite meander/reach outputs when `dx^2 + dy^2` overflows.

## Verification

- Post-final-edit: `biome check`, `@arcward/worldgen` `tsc --noEmit`, `node tools/check/src/cli.ts`, `@arcward/worldgen` Node Vitest, and `turbo run typecheck lint --affected`.
