# 2026-12-10 — Live M3/M4/M6 Quad Render Bridges (`?flags=orbital-relays`, `migration-flocks`, `rim-wall-plumes`, `cloud-glories`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`@terrain-fix`)
- **Branch:** `antigravity/feat-flags-m3-m4-m6-quad-render-bridges`
- **Owned Scope:**
  - `packages/render/src/index.ts` (additive public exports for `orbital-relays`, `migration-flocks`, `rim-wall-plumes`, `cloud-glories`)
  - `apps/web/src/flags/{orbital-relays,migration-flocks,rim-wall-plumes,cloud-glories}.ts`
  - `apps/web/src/{orbital-relays,migration-flocks,rim-wall-plumes,cloud-glories}/{boot,render-bridge}.ts`
  - `apps/web/src/flags/quad-render-bridges.{test,browser.test}.ts`
  - Zero edits to `packages/core`, `apps/web/src/system-space/**`, or any render pass internals.

## What Changed

1. **`@arcward/render` Public Exports (`packages/render/src/index.ts`):**
   - Exported `OrbitalRelaysPass` (`#3345`), `MigrationFlocksPass` (`#3399`), `RimWallPlumesPass` (`#3413`), and `CloudGloriesPass` (`#3429`), along with their factories, shader sources, constants, and public TypeScript interfaces.
2. **Zero-Cost Lazy Feature Flag Modules (`apps/web/src/flags/*.ts`):**
   - Added auto-discovered `?flags=orbital-relays`, `?flags=migration-flocks`, `?flags=rim-wall-plumes`, and `?flags=cloud-glories` modules with zero eager runtime value imports (`bundle-diet.test.ts` clean), transferring dedicated `MessageChannel` ports to the render worker during `configure()` and lazily importing each `boot.ts` in `apply()`.
3. **Auto-Discovered Render-Worker Bridges & Main-Thread Controllers (`apps/web/src/{orbital-relays,migration-flocks,rim-wall-plumes,cloud-glories}/{render-bridge,boot}.ts`):**
   - Each `render-bridge.ts` exports `attachRenderBridge` for zero-conflict auto-discovery in `apps/web/src/workers/render-bridges.ts`, sanitizing incoming payloads, guarding `ringKey` mismatches, propagating `setRing?.(spec)` and `setReducedMotion(...)`, and isolating errors via `obs.error`.
   - Each `boot.ts` syncs `app.spec` / `onRingChange`, live `prefers-reduced-motion: reduce`, and passive (`{ passive: true }`) domain events (`arcward:system-space-render` for `orbital-relays`, live `arcward:ecology` `seasonKind` for `migration-flocks`, and per-flag state events), tearing down every listener and closing ports cleanly in `stop()`.
4. **Unit & Real Chromium Tests (`quad-render-bridges.{test,browser.test}.ts`):**
   - Verified flag & bridge auto-discovery, defensive sanitization, live event & `prefers-reduced-motion` routing, `ringKey` mismatch protection, early dispose cleanup, and real browser `MessageChannel` end-to-end delivery.

## Verification

- `pnpm exec biome check` (changed files): **0 issues**
- `pnpm exec tsc -p packages/render/tsconfig.json --noEmit`: **0 errors**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/quad-render-bridges.test.ts src/skeleton/bundle-diet.test.ts src/workers/render-bridges.test.ts`: **PASS**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/quad-render-bridges.browser.test.ts`: **PASS**
- `pnpm --filter @arcward/web build`: **PASS**
