# 2026-12-08 — Micro-life & digging guards (`Closes #922`)

- **Tool / model:** `[antigravity hydrogen-l-tf-high]`
- **Branch / issue:** `antigravity/fix-922-micro-life-digging-guards`, `Closes #922`

## What changed

1. **`packages/render/src/micro-life/pass.ts` & `pass.test.ts`:**
   - Guarded `ring.widthM`, `ctx.view.u`, `absS(ctx.view)`, and `ctx.timeS` in `MicroLifePass.encode()` against non-finite inputs (`NaN`/`Infinity` / non-positive `widthM`) before calling `lightAtInto`, `computeCameraWrapInto`, and `packMicroLifeUniforms`.
   - Added unit test verifying `MicroLifePass.encode()` writes only finite uniform values when given `NaN`/`±Infinity` view fields and invalid `ring.widthM`.
2. **`packages/render/src/digging/digging.wgsl`:**
   - Guarded specular half-vector normalization (`let Hsum = L + V;`) against `dot(Hsum, Hsum) <= 1e-10` on exact antipodal views (`L == -V`), falling back to `N` instead of `normalize(0)`.
3. Audited remaining files cleanly (`packages/render/src/surfaces/pass.ts`, `packages/render/src/digging/{pass,atlas-pool,surface-nets}.ts`, `packages/light/src/{light,spectacle,artificial/inspect,shader/light-wgsl}.ts`): `0` further bugs found.

## Checks

- `pnpm --filter @arcward/render exec vitest run --project node src/micro-life/ src/digging/` — `5/5` files, `27/27` tests passed
- `pnpm --filter @arcward/light test` — `5/5` files, `35/35` tests passed
- `pnpm exec turbo run typecheck lint --affected` — passed
- `node tools/check/src/cli.ts` — passed
