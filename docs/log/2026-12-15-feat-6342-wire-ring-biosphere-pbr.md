# Work Log: Wire Per-Ring FloraGrammar Palettes & RingProvinceMutation PBR Surfaces (#6342)

**Issue:** #6342 (refs #5375, #5673, #5677)
**Author:** `[antigravity render-terrain]`
**Branch:** `antigravity/feat-6342-wire-ring-biosphere-pbr`

## Scope
- `packages/render/src/terrain/materials/library.ts`
- `packages/render/src/terrain/pass.ts`
- `packages/render/src/trees/pass.ts`
- `apps/web/src/integration/worldgen-link.ts`
- Unit & integration tests + Stage 1/2 verification (0.00 ms extra GPU cost; canonical `amber-hollow` unchanged for 17/17 ref views).
