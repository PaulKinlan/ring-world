# 2026-12-09 — feat(web): wire ?flags=shadow-squares (#2831)

Tool/model: `[antigravity gemini-flash-next]`

## What was done

Wired `?flags=shadow-squares` (`ShadowSquaresPass` from `#2831`) into `@arcward/web` with zero bare `/` cold-boot impact (`0` edits to `workers/render.ts`, `skeleton/wire.ts`, `packages/core`, or `packages/render`):

1. **`apps/web/src/shadow-squares/render-bridge.ts`:**
   - Auto-discovered via `workers/render-bridges.ts` (`attachRenderBridge`), binds `__arcwardShadowSquaresPort`, clamps gain & cave inputs (`intensity`, `wireGlintGain`, `twilightGain` in `[0, 2]`, `enclosure` in `[0, 1]`), enforces `ringKey` across `onRing`/`onPasses`, and forwards state to `ShadowSquaresPass`.
2. **`apps/web/src/shadow-squares/boot.ts` & `apps/web/src/flags/shadow-squares.ts`:**
   - Transfers `MessageChannel` port in `configure(opts)` and lazy-imports `boot.ts` inside `apply(app)`, syncing `prefers-reduced-motion: reduce`, craft underground altitude culling (`altAglM < -25 m`), and ring hot-swaps, with idempotent `stop()`.
3. **`apps/web/src/flags/shadow-squares.test.ts`:**
   - Verified `allFlags()` uniqueness, `SKELETON_DEFAULT_FLAGS` dormancy, `workers/render-bridges` discovery, `MessageChannel` transfer/cleanup, gain sanitization, and `stop()` idempotency.

## Verification

- `pnpm exec biome check apps/web/src/flags/shadow-squares* apps/web/src/shadow-squares`
- `pnpm --filter @arcward/web exec tsc --noEmit`
- `pnpm --filter @arcward/web exec vitest run --project node src/flags/shadow-squares.test.ts src/workers/render-bridges.test.ts src/skeleton/flags.test.ts`
- `node tools/check/src/cli.ts`
- `pnpm --filter @arcward/web build`
