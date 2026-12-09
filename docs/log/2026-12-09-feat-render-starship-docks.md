# 2026-12-09 — Glowing Starship Landing Pads & Holographic Approach Funnels (`StarshipDocksPass`)

- **Agent:** `[antigravity auto]` (`render-sky`)
- **Branch:** `antigravity/feat-render-starship-docks`
- **Refs:** `#736` (render visual milestones & Metal 3 frame budget)
- **Feature Flag:** `?flags=starship-docks` (`PASS_ORDER.trees + 12 = 232`, strictly between `models` 230 and `hero-landmarks` 234; auto-discovered via `packages/render/src/frame/passes.ts` with `0` edits to `index.ts` or `public.ts`)

## Summary

Implemented `StarshipDocksPass` — No Man's Sky-inspired procedural coastal and highland starship landing pads with illuminated octagonal deck inlays, corner landing beacon pylons, and 4 stacked concentric octagonal holographic approach funnel guide rings pulsing downward toward approaching craft across open Ringworld and O'Neill Option B land strips.

## Owned Files (`7` total)

1. `packages/render/src/starship-docks/placement.ts` — Deterministic sector scatter (`760 m` cells, `maxDocks = 128`, `64 B` stride `16` floats/instance), wrap-safe `floorMod`/`deltaAlong` across `s = 0 / C`, default `groundSampler = syntheticHeightRaw` rejecting ocean basins (`hC < 1.2`), submerged perimeter corners (`h < -0.5`), and steep cliffs (`relief > 0.55 * radiusM`), O'Neill Option B window-strip exclusion (`isOneillWindowStrip` center + `±(radiusM + 14 m)` margin) with `funnelScale` ceiling clamp, `approachFactor` (`1 - smoothstep(45, 320, dist)`), `starshipDocksSkipReason` (`uninhabitable` / `underground` / `none`), and zero-alloc `packStarshipDocksInto` via reusable `StarshipDocksPackScratch` + `StarshipDocksPackResult`.
2. `packages/render/src/starship-docks/mesh.ts` — Deterministic `buildStarshipDockMesh()` (`0` `Math.random()`, outward-CW winding, `32 B` vertex stride, `uint32` indices): anchored octagonal pedestal foundation skirt (`z = -0.45..+0.02`), beveled brushed-titanium landing deck (`z = 0.06`), luminous touchdown inlays + forward approach chevron (`matBand = 0.35`), 4 corner armored pylons with glowing diamond beacon crowns (`matBand = 0.55`), and 4 stacked double-sided concentric octagonal holographic approach funnel rings (`z = 0.48..2.705`, `r = 0.78..1.68`, `zoneParam = 0.55..1.00`, `matBand = 0.88..0.98`).
3. `packages/render/src/starship-docks/starship-docks.wgsl` — Conditional `shader-f16` packed varyings (`sd_f16`/`sd_v2..sd_v4` with pure-`f32` fallback), `CYLINDER_MATH_WGSL` (`sincSafe`) curved tangent & normal transforms, downward-cascading approach pulse wave + corner beacon strobes strictly gated on `motionScale` (`0.0` under `prefers-reduced-motion` -> `0`-px freeze), Blinn-Phong metallic deck highlights (analytic `h4^4`, `0` `pow()`), nocturnal emissive boost, IGN screen-door distance fade in outer 20% (`0` scale shrinking), `0` `dpdx`/`dpdy`/`fwidth`/barriers, guarded `inverseSqrt(max(..., 1e-12))`.
4. `packages/render/src/starship-docks/pass.ts` — `StarshipDocksPass` (`order = 232`, `flag = 'starship-docks'`), conditional `shader-f16` (`device.features?.has('shader-f16')`), hardened `#initToken`/`#destroyed` preemption before & after buffer creation + `try/catch` cleanup on OOM, underground `0`-draw fast-skip via `this.#groundSampler` (default `syntheticHeightRaw`), single coalesced instanced draw (`shared?.hasDepth && shared.hasReadOnlyDepth !== true && hifiCtx.prepassRan !== true`) with 5-arg `applySharedColorViewport`, standalone fallback with nested `try/finally { pass?.end(); }` attachment clearing, idempotent `destroy()`, positive-wrapped `animTime`, and zero per-frame allocations in `encode()`.
5. `packages/render/src/starship-docks/pass.test.ts` — Node unit tests covering flag-gated auto-discovery, order 232, CW outward mesh & VRAM budget, `syntheticHeightRaw` ocean/perimeter/cliff rejection, underground/wrecked fast-skip, `s = 0 / C` wrap parity, O'Neill Option B exclusion, WGSL static invariants (`f16`/`f32`, zero `pow`/derivatives/barriers), `#initToken` preemption & OOM cleanup, coalescing & read-only depth fallback, and Rule-9 `measureBudget` CPU packing budget (`10x` cap `< 2.5 ms`).
6. `packages/render/src/starship-docks/pass.browser.test.ts` — Real WebGPU Metal 3 browser tests covering auto-discovery, underground `0`-draw fast-skip, 1 coalesced instanced draw rendering glowing pads & funnels, live pulse animation vs exact `0`-px `reducedMotion` freeze, O'Neill Option B land-strip rendering, reversed-Z foreground depth occlusion (`0` leaked pixels), `f32` + `shader-f16` compilation, and 1080p high `timestamp-query` GPU budget (`isSoftwareWebGpuAdapter` cap `isSoftware ? 25.0 : 0.8`, zero software skips).
7. `docs/log/2026-12-09-feat-render-starship-docks.md` — This session log.

## Measured Performance & Verification

| Check | Command | Result |
| --- | --- | --- |
| Biome | `pnpm exec biome check packages/render/src/starship-docks/` | PASS (`5` files, `0` issues) |
| Typecheck | `pnpm --filter @arcward/render exec tsc --noEmit` | PASS (`0` errors) |
| Node unit + CPU budget | `pnpm --filter @arcward/render exec vitest run --project node src/starship-docks/` | PASS (`5/5`): `packStarshipDocksInto` **`0.0624 ms`** (`normalised=0.0624`, `factor=1.00`, Rule-9 `10x` cap `2.5 ms`, budget `0.25 ms`) |
| Metal 3 WebGPU browser + GPU budget | `CI=1 pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/starship-docks/pass.browser.test.ts` | PASS (`3/3`): `f16=true`, `sw=false`, `drawn=6`, `approaching=1`, `calls=1`, **`1920x1080 high p50=0.0437 ms p95=0.3888 ms`** (`n=16`, `<= 0.20 ms` budget, `< 0.8 ms` HW / `25.0 ms` SW cap, `0` WebGPU validation errors, `0`-px `reducedMotion` freeze, `0`-px depth leak) |
| Repo invariants | `node --experimental-strip-types tools/check/src/cli.ts` | PASS (`repo checks passed`) |
| Web production build | `pnpm --filter @arcward/web run build` | Verified post-rebase |

## Unfinished / Follow-ups

- None for this standalone flag-gated pass. Visual wiring into a default experience preset or Flag Hub bundle can reference `?flags=starship-docks` in a separate follow-up once this PR merges.
