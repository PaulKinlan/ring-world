# 2026-12-10 — Live M3/M4/M5 Trio Render Bridges (`?flags=physical-artifacts`, `?flags=shelter-hearth`, `?flags=subsun-glitter`)

- **Agent / Model:** `antigravity gemini-4-neon` (`@terrain-fix`)
- **Branch:** `antigravity/feat-flags-m3-m4-m5-trio-render-bridges`
- **Scope (`13` files):**
  - `packages/render/src/index.ts` (strictly additive public exports for `ArtifactsPass`, `ShelterHearthPass`, and `SubsunGlitterPass`)
  - `apps/web/src/artifacts/{render-bridge.ts,render-sync.ts}` + `apps/web/src/flags/physical-artifacts.ts`
  - `apps/web/src/shelter-hearth/{render-bridge.ts,boot.ts}` + `apps/web/src/flags/shelter-hearth.ts`
  - `apps/web/src/subsun-glitter/{render-bridge.ts,boot.ts}` + `apps/web/src/flags/subsun-glitter.ts`
  - `apps/web/src/flags/{trio-render-bridges.test.ts,trio-render-bridges.browser.test.ts}`
  - `docs/log/2026-12-10-feat-flags-m3-m4-m5-trio-render-bridges.md`

## What Changed

1. **Additive `@arcward/render` Exports (`packages/render/src/index.ts`):**
   - Exported the 3 freshly merged WebGPU passes (`ArtifactsPass` / `createArtifactsPass`, `ShelterHearthPass` / `createShelterHearthPass`, `SubsunGlitterPass` / `createSubsunGlitterPass`), their WGSL constants, flags, pass orders, HDR caps, and TypeScript interfaces.
2. **Live M4 `?flags=physical-artifacts` 3D Render Bridge (`apps/web/src/artifacts/{render-bridge.ts,render-sync.ts}`, `apps/web/src/flags/physical-artifacts.ts`):**
   - Preserved 100% of existing `?artifact=` permalink capture and `attachPhysicalArtifacts` behavior while adding a dedicated `MessageChannel` (`__arcwardPhysicalArtifactsPort`) transferred to the render worker.
   - Auto-discovered `apps/web/src/artifacts/render-bridge.ts` (`attachRenderBridge`) streams sanitized `ArtifactRenderItem[]` (`<= 64`, finite `RingPos`, closed `kind`/`material`/`scaleMode`/`state`), `reducedMotion`, and `ringKey` directly into `ArtifactsPass`.
   - Lazy-loaded `apps/web/src/artifacts/render-sync.ts` listens passively (`{ passive: true }`, `WeakSet<Event>`-deduplicated on `doc` + `win`) to live `arcward:physical-artifacts` (`PhysicalArtifactsPanelDetail`) snapshots (parsing bottle state + chime scale/material/audible resonance) and optional `arcward:physical-artifacts-render` overrides.
3. **Live M5 `?flags=shelter-hearth` Render Bridge (`apps/web/src/flags/shelter-hearth.ts`, `apps/web/src/shelter-hearth/{render-bridge.ts,boot.ts}`):**
   - Zero-cost lazy flag module + auto-discovered `MessagePort` (`__arcwardShelterHearthPort`) bridging `active`, `reducedMotion`, `hearths`, `airDensityOverride`, and `ringKey` into `ShelterHearthPass`.
   - Passively couples live M5 `arcward:building-enclosure` (`BuildingEnclosureDetail`, rejecting Option B glass bays and falling back to deterministic ring-seeded camp hearths when `hearths === null`) and `arcward:gear-beacon-deployed` (`{ ringKey, pos, label }`) directly into `ShelterHearthPass.setHearths(...)`.
4. **Live M3 `?flags=subsun-glitter` Render Bridge (`apps/web/src/flags/subsun-glitter.ts`, `apps/web/src/subsun-glitter/{render-bridge.ts,boot.ts}`):**
   - Zero-cost lazy flag module + auto-discovered `MessagePort` (`__arcwardSubsunGlitterPort`) bridging `active`, `reducedMotion`, `arcward:subsun-glitter-state`, and `ringKey` into `SubsunGlitterPass`.

## Verification

- `pnpm exec biome check` (`12` files): **0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit` + `apps/web/tsconfig.json` + `apps/web/tsconfig.node.json`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`trio-render-bridges.test.ts` 5/5, `physical-artifacts.test.ts` 3/3, `render-bridges.test.ts` 4/4, `bundle-diet.test.ts` 3/3): **4/4 files, 15/15 PASS (`1.25 s`)**
- `@arcward/render` Node Vitest (`artifacts/pass.test.ts` 6/6, `shelter-hearth/pass.test.ts` 5/5, `subsun-glitter/pass.test.ts` 5/5, `frame/passes.test.ts` 2/2): **4/4 files, 18/18 PASS (`2.47 s`)**
- `@arcward/web` real Chromium (`--project chromium-isolated src/flags/trio-render-bridges.browser.test.ts src/flags/physical-artifacts.browser.test.ts`): **2/2 files, 4/4 PASS (`85 ms` + `225 ms`)**
- `pnpm --filter @arcward/web run build` (`vite build`): **PASS (`2,087` modules, `3.13 s`)**
