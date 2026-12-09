# 2026-12-08 — Fix shadows non-finite guards, redundant ShadowResources uploads, and ContactShadowPass post-destroy encode (#951)

**Tool / model:** Antigravity (`hydrogen-l-tf-high`)  
**Issue:** #951 (`found`, `bug`, `size-S`)  
**Branch:** `antigravity/fix-951-shadows-guards`

## What changed

1. **`HeightfieldPart.encode` guards & dirty-checking (`packages/render/src/shadows/heightfield.ts`):**
   - Guarded `ring.circumferenceM > 0`, `ring.radiusM > 0`, and finite `ctx.view.{ts0,s,u,h}` before computing `camS`/`camU`, planning blits, or writing `ShadowResources.uniformData`, preventing `NaN` from poisoning `shadowAt()` across lit passes.
   - Checked `Number.isFinite(star.{x,y,z})` before starting heightfield march jobs and sanitized `this.#star.angularRadius` when writing `MarchParams`.
   - Compared `hfLevel` and `hfInfo` slots against `resources.uniformData` before calling `resources.markDirty()`, skipping redundant per-frame `queue.writeBuffer` uploads when `source === null` or values are unchanged.
2. **`CascadeShadowPart.encode` early skip (`packages/render/src/shadows/cascade-part.ts`):**
   - Skipped `this.#starSource(ctx, star)` (`lightAtInto`) when `casters.length === 0`.
3. **`ContactShadowPass` post-destroy & dimension guards (`packages/render/src/shadows/contact.ts`):**
   - Added `#destroyed` flag so `encode()` is a safe no-op after `destroy()` instead of allocating a new `#tex` and binding a destroyed `#fallbackNrView`.
   - Clamped output dimensions against `device.limits.maxTextureDimension2D`.
4. **Tests (`packages/render/src/shadows/lifecycle.test.ts`):**
   - Added regression test covering redundant uniform upload skipping, non-finite view sanitization, `CascadeShadowPart` caster-empty skip, `ContactShadowPass` dimension clamp, and post-`destroy()` no-op.

## Checks

- `pnpm --filter @arcward/render test --project node src/shadows/` — `6/6` files, `59/59` tests passed (`2.45 s`).
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/shadows/` (`apple · metal-3`) — `5/5` files, `20/20` tests passed (`2.13 s`).
- `node tools/check/src/cli.ts && pnpm turbo run typecheck lint --affected` — `4/4` tasks passed (`1.216 s`).
