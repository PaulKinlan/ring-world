# 2026-12-09 — `#2219` Native Closed-Cylinder Auto-Activation in `@arcward/render`

- **Tool / Model:** Antigravity (`render-taa` swarm worker)
- **Branch:** `antigravity/feat-2219-oneill-native-auto-activation` (branched from `origin/main` `9cbeab41960d3a89432b8a6227c5bdf2e6fc4ae5`, `Refs #2219`)
- **Open-PR & active-builder overlap check:** Verified `0` overlap with `#3655` (`oneill-mirror-glint/*`), `#3702` (`skeleton/wire.ts`), `@render-trees` (`skeleton/flags.ts`), and `@ui-craft` (`ring-picker`, `options-drawer`, `flags/oneill-cylinder.ts`).

## 1. Root-Cause Audit (`?ends=caps&bands=6` without extra flags)

When opening `/r/solaris?ends=caps&bands=6` (or switching to a closed cylinder via `setRing`), core `SkyPass` / `HifiSkyPass`, `AtmosphereHifiPass`, `TerrainPass`, and `WaterPass` already read `ring.ends === 'caps'` / `windowBandPairCount(ring)`, **but** `Renderer` computed `this.#entries` once in its constructor from `opts.flags` alone, leaving the closed-cylinder visual overlay passes (`endcap-veil`, `oneill-mirror-glint`, `axial-beams`, `cylinder-cityglow`, `habitat-lights`) completely dormant unless manual `?flags=...` parameters were supplied.

## 2. Implementation (`5` `.ts` files, `0` edits to `packages/core`, `apps/web`, or `.wgsl`)

- **`packages/render/src/frame/passes.ts` & `packages/render/src/index.ts`:**
  - Added `CLOSED_CYLINDER_AUTO_FLAGS` (`endcap-veil`, `oneill-mirror-glint`, `axial-beams`, `cylinder-cityglow`, `habitat-lights`) and `isClosedCylinderRing(ring)` (`ring?.ends === 'caps' || ring?.bands > 1`).
  - Extended `enabledPasses(entries, flags, ring?)` cleanly: when `ring` is omitted or an open `ends === 'rim'` ring, pass filtering is 100% unchanged (`0` open-ring passes added, existing pass discovery tests untouched); when `isClosedCylinderRing(ring)` is true, closed-cylinder passes auto-activate unless explicitly opted out via `no-<flag>` / `-<flag>`.
- **`packages/render/src/frame/renderer.ts`:**
  - Tracks `#allEntries` and `#mountedEntries` so `setRing(ring)` resolves `enabledPasses(this.#allEntries, this.#opts.flags, ring)` both on initial `setRing` and across runtime `open <-> caps` switches (preserving open-ring passes via `setRing` without rebuilding them, mounting newly needed cylinder passes asynchronously via shared `#initSinglePass()`, destroying deselected auto-mounted passes cleanly on `caps -> open`, and fencing stale async `setRing` transitions via `#reconcileGen` / `#initPassesInFlight`).
- **`packages/render/src/frame/passes.test.ts` & `packages/render/src/frame/renderer.test.ts`:**
  - Added unit tests covering `isClosedCylinderRing`, default open-ring invariance, closed-cylinder auto-activation + `no-<flag>` / `-<flag>` opt-outs, direct boot on `ends === 'caps'`, runtime `open -> caps -> open` pass reconciliation, and mid-async-init race cancellation (`0` `setTimeout`s).

## 3. Verification Protocol Run After Final File Edit

- `biome check --vcs-enabled=false` on the `5` edited `.ts` files
- `pnpm --filter @arcward/render exec tsc -p tsconfig.json --noEmit`
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 25 src/frame/passes.test.ts src/frame/renderer.test.ts`
- `pnpm --filter @arcward/render exec vitest run --project node --maxWorkers=4`
- `node --experimental-strip-types tools/check/src/cli.ts`
- `pnpm --filter @arcward/tool-check test`
- `pnpm --filter @arcward/web build`
- Clean `6`-file scope check, `expect(` delta (`EXPECT_REM=0`), `0` `#8544` IP additions across diff and log, `0` banned test tokens, and `git merge-tree --write-tree origin/main HEAD` (`MT_MAIN_RC=0`).

## 4. Merge & Local `pnpm check` (`#4566`, `render-terrain`)

- Merged `origin/main` (`f5c9aec5bea8`) -> `027626df6` (`pnpm install --frozen-lockfile`: `Already up to date`, `2.3s`).
- Ran uncached `pnpm check` on `027626df6`: `pnpm check passed on 027626df6 in 269 s` (`repo checks`: `17/17`, `typecheck and lint`: `3 s`, `@arcward/render:test`: `461 passed | 1 skipped (462)` files / `2504 passed | 1 skipped (2505)` tests in `149.30s` (`155 s`), `@arcward/web:test` node: `238 passed (238)` files / `1394 passed (1394)` tests in `97.73s` (`106 s`)).
- Re-ran cached `pnpm check` on final commit after updating this log file (`0` `.ts`/`.wgsl` changes).
