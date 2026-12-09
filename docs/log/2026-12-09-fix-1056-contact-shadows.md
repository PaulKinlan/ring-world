# 2026-12-09 — Live `ContactShadowsRenderPass` wiring & translucent-foliage contact shadows (#1056)

**Tool / model:** Antigravity (`gemini-4-neon`)

## What was found
1. During Priority #0 live Apple Metal 3 visual auditing (`#736` / walking-height realism), `ContactShadowPass` (`packages/render/src/shadows/contact.ts`) and `shadowContactAt(...)` (`packages/render/src/shadows/shadow-sample.wgsl`) were found to be dead code in production: nothing instantiated or encoded `ContactShadowPass` after `PrepassPass` (`PASS_ORDER.prepass = 150`), leaving `shadowU.contactInfo.x = 0` on every frame even with `?flags=render-hifi,render-shadows` on `high` (`hero`) quality.
2. `ContactShadowPass.encode(...)` (`packages/render/src/shadows/contact.ts`) allocated a fresh `{ label: 'contact shadows' }` compute-pass descriptor on every frame.
3. Upon wiring `ContactShadowPass` live and inspecting walking-height `amber-hollow` grass meadows on real Apple Metal 3, thin translucent grass blades cast `1.0` solid-rock umbra onto both neighboring blades in the same clump and the ground beneath them, producing harsh pitch-black silhouettes at grass bases.

## What changed
- **`packages/render/src/shadows/contact-pass.ts`:** Added `ContactShadowsRenderPass` (`name = 'contact-shadows'`, `order = CONTACT_SHADOWS_PASS_ORDER = 155`, strictly after `PASS_ORDER.prepass = 150` and before `PASS_ORDER.ambient = 160`). Acquires `ShadowResources.acquire(device)`, encodes `ContactShadowPass` when `ctx.prepassRan && ctx.targets` on `hero` (`high`) tier, releases target + clears `setContactShadow(null)` when prepass did not run or on `laptop` (`low`) tier, and rolls back / destroys cleanly.
- **`packages/render/src/contact-shadows/pass.ts`:** Added thin auto-discovered pass entry point gated behind `export const flag = 'render-shadows'` (matching `hifi-sky/pass.ts` and `atmo-hifi-apply/pass.ts`).
- **`packages/render/src/shadows/contact.ts`:** Cached `readonly #passDesc: GPUComputePassDescriptor = { label: 'contact shadows' }` for zero per-frame allocations and exposed `releaseTarget()`.
- **`packages/render/src/shadows/contact.wgsl`:** Read `normalRoughness.a` foliage flag bit (`bit 1`, `3.0 / 255.0` written by `GroundCoverPass` and `TreesPass`) on ray hits only (`0` extra fetches on misses). Solid rock/boulder/terrain occluders (`(hitFlags & 2u) == 0u`) keep full `1.0` occlusion; translucent foliage occluders soften to `CONTACT_FOLIAGE_CASTER_WEIGHT = 0.55` on terrain and `CONTACT_FOLIAGE_SELF_WEIGHT = 0.30` on foliage receivers so grass tufts sit softly grounded without pitch-black self-shadowing.
- **`packages/render/src/shadows/{lifecycle.test,pass.browser.test}.ts`:** Added Node lifecycle/OOM/gating tests and real WebGPU discovery + opaque-vs-foliage occlusion tests.

## Measurements (real Apple Metal 3, `1920×1080 high`, 12 M1.5 flags)
- `great-noon-walk`: `gpu.contact-shadows` **`0.114 ms` p50 / `0.136 ms` p95** (`TOTAL 3.959 ms`, `0` errors)
- `ref-from-the-ridge`: `gpu.contact-shadows` **`0.114 ms` p50 / `0.242 ms` p95** (`TOTAL 3.853 ms`, `0` errors)
- `ref-into-the-ground`: `gpu.contact-shadows` **`0.118 ms` p50 / `0.292 ms` p95** (`TOTAL 4.162 ms`, `0` errors)
- Visual verification on `amber-hollow` (`1440×900 high`, `t=0.43` & `t=0.32`, full 16-flag M1.5): soft directional contact shadows pool beneath every grass clump with zero black blade self-shadowing artifacts.

## What was checked
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/render typecheck`: PASS
- `pnpm --filter @arcward/render lint`: PASS
- `pnpm --filter @arcward/render test` (`src/shadows/` + `src/frame/`): PASS
- `pnpm --filter @arcward/render test:browser` (`src/shadows/pass.browser.test.ts` + `src/shadows/contact.browser.test.ts`): PASS
- `pnpm bench --visual --hardware`: PASS (`4/4`)
