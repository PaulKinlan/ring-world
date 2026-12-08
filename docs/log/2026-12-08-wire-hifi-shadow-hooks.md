# 2026-12-08 — Wire live `ShadowResources` (`shadowAtWgsl`) into terrain, ground cover, and tree passes

- **Tool / model:** Antigravity (`gemini-pro-next` / `auto`, worker `@render-post`)
- **Branch:** `antigravity/wire-hifi-shadow-hooks` (branched from `origin/main` `1eb19b5`)
- **Refs:** #152 (`render-hifi-integration`), #156 (`render-shadows`)

## What changed

Follow-up hook-binding wiring connecting the live device-shared `ShadowResources` singleton from `#156` (`7e7e90b`) into the three M1/M1.5 opaque lit passes (keeping all raw `.wgsl` files, `trees/lighting.ts`, `packages/core`, and the neutral 0-binding `packages/render/src/shadows/shadow-at.wgsl` stub intact):

- [`packages/render/src/terrain/pass.ts`](../../packages/render/src/terrain/pass.ts): switched `buildTerrainShaderWgsl()` from neutral `shadow-at.wgsl?raw` to `shadowAtWgsl(1)` (`../shadows/shadow-at.ts`), appended `ShadowResources.for(device).layout` at bind group `1` (leaving `@group(2)` free for `AmbientResources` once `#158` lands and `@group(3)` free for `terrain-material.wgsl`), flushed dirty shadow uniforms (`if (!this.#dirty) return;`) and bound `shadows.bindGroup` at group `1` in `#drawGeometry()`, and dropped the reference (without destroying the device-shared singleton) in `destroy()`.
- [`packages/render/src/groundcover/pass.ts`](../../packages/render/src/groundcover/pass.ts): switched `buildGroundCoverShaderWgsl()` to `shadowAtWgsl(1)`, appended `shadows.layout` at bind group `1`, bound `shadows.bindGroup` at group `1` in `prepass()` and (after `shadows.flush()`) in `encode()`, and cleared `#shadows = null` in `destroy()`.
- [`packages/render/src/trees/pass.ts`](../../packages/render/src/trees/pass.ts): switched both `buildTreeMeshShaderWgsl()` and `buildTreeImpostorShaderWgsl()` to `shadowAtWgsl(2)` so the existing per-bucket `DrawBucket` dynamic uniform remains undisturbed at `@group(1)` (leaving `@group(3)` free for `AmbientResources`), appended `shadows.layout` at bind group `2` on `meshPipelineLayout` and `impostorPipelineLayout`, flushed and bound `shadows.bindGroup` once per mesh group and once per impostor group in `#recordDraws()`, and cleared `#shadows = null` in `destroy()`.
- [`packages/render/src/shadows/lit-wiring.browser.test.ts`](../../packages/render/src/shadows/lit-wiring.browser.test.ts): standalone WebGPU regression test verifying the `@group(1)` / `@group(2)` `shadowU` declarations across all four composed shaders, confirming `ShadowResources.for(device).setCloudShadow(blackView)` strictly darkens sunlit rendered `TerrainPass` output (`shadowedSum < litSum * 0.85`), and verifying clearing back to `null` restores bit-identical pixels (`restoredDiffs === 0`).

Zero per-frame JS heap allocations. When `ShadowsPass` (`?flags=render-shadows`) is inactive, `ShadowResources`'s zero-initialized uniforms and 1×1 white default map evaluate `shadowAt(...) == 1.0`.

## Scope follow-ups kept separate

- `AmbientResources` wiring (`@group(2)` on terrain/ground cover, `@group(3)` on trees) follows once `#158` (`PR #364`) merges.
- Optional `terrain-material.wgsl` (`@group(3)` on `TerrainPass`) behind `?flags=surfaces` follows in its own isolated PR to keep this shadow-binding diff minimal and independently reviewable.

## Verified (`0` errors, `0` warnings)

- `pnpm exec biome check packages/render/src/terrain/pass.ts packages/render/src/groundcover/pass.ts packages/render/src/trees/pass.ts packages/render/src/shadows/lit-wiring.browser.test.ts` — PASS.
- `pnpm --filter @arcward/render exec tsc --noEmit` — PASS.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- Headless Apple Metal 3 WebGPU Vitest (`chromium-isolated`, **5/5 files, 31/31 tests PASS in `7.39 s`**):
  - `src/shadows/lit-wiring.browser.test.ts`: **2/2 PASS (`182 ms`)**
  - `src/frame/hifi.browser.test.ts`: **4/4 PASS (`1267 ms`)**
  - `src/terrain/pass.browser.test.ts`: **17/17 PASS (`5691 ms`; golden `8/9216`, seam `20/9216`, CPU `0.212 ms`)**
  - `src/groundcover/pass.browser.test.ts`: **3/3 PASS (`1342 ms`)**
  - `src/trees/pass.browser.test.ts`: **5/5 PASS (`758 ms`; warm encode CPU `0.100 ms`)**
- Node Vitest `src/{terrain,groundcover,trees,shadows,frame}/` — **25/25 files, 163/163 tests PASS (`4.44 s`)**.

## Round-2 review fix (`PRRT_kwDOWKvz287BVF1f`: shared `ShadowResources` ownership)

- [`packages/render/src/shadows/resources.ts`](../../packages/render/src/shadows/resources.ts): added reference-counted ownership (`static acquire(device)`, `retain()`, `release()`, `get destroyed()`), made `destroy()` idempotent (clearing `refCount`), and guarded `flush()` on `#destroyed`.
- [`packages/render/src/shadows/pass.ts`](../../packages/render/src/shadows/pass.ts): switched `init()` to `ShadowResources.acquire(device)` (releasing any prior handle after acquiring to avoid churn on same-device re-init); updated `destroy()` to clear producer bindings (`setCascadeMap(null)`, `setHfShadow(null)`, `setContactShadow(null)`), call `release()`, and `flush()` immediately if surviving consumers keep the shared instance alive.
- [`packages/render/src/terrain/pass.ts`](../../packages/render/src/terrain/pass.ts), [`packages/render/src/groundcover/pass.ts`](../../packages/render/src/groundcover/pass.ts), [`packages/render/src/trees/pass.ts`](../../packages/render/src/trees/pass.ts): switched from `ShadowResources.for(device)` to `ShadowResources.acquire(device)` paired with `this.#shadows?.release()` in `destroy()` (and added `shadows.flush()` before `prepass()` binding in `GroundCoverPass`).
- [`packages/render/src/shadows/lit-wiring.browser.test.ts`](../../packages/render/src/shadows/lit-wiring.browser.test.ts): added a 3rd WebGPU test initializing `ShadowsPass` alongside `TerrainPass`, attaching and destroying a transient `HF_SHADOW_FORMAT` texture as `ShadowsPass.destroy()` executes, confirming `shared.destroyed === false`, `0` WebGPU validation errors on the next rendered frame, bit-identical unshadowed output vs baseline, and `shared.destroyed === true` once `r.destroy()` releases `TerrainPass`.
- Re-verified (`0` errors, `0` warnings):
  - `biome check` (6 edited TS files) — PASS.
  - `@arcward/render tsc --noEmit` — PASS.
  - `node tools/check/src/cli.ts` — PASS.
  - Node Vitest `src/{terrain,groundcover,trees,shadows,frame}/` — **25/25 files, 163/163 tests PASS (`3.57 s`)**.
  - Headless Apple Metal 3 WebGPU Vitest (`chromium-isolated`, **6/6 files, 26/26 tests PASS in `1.88 s`**): `lit-wiring` 3/3 (`109 ms`), `cascade-part` 8/8 (`97 ms`), `heightfield` 6/6 (`136 ms`), `contact` 1/1 (`13 ms`), `trees/pass` 5/5 (`195 ms`, warm encode CPU max `0.115 ms`), `groundcover/pass` 3/3 (`267 ms`).
