# 2026-12-09 — `#1101` PR 2/3: Terrain Streaming Velocity-Bias & Craft Corridor Prefetch Wiring

- **Tool / model:** `[antigravity gemini-4-neon-high]` (`@render-post`)
- **Issue:** `#1101` (`Refs #1101`, `Refs #331`) — PR 2/3 (wires `packages/render/src/craft/lookahead.ts` from `#1186` into `TileStreamer`, `TerrainPass`, and `Renderer` strictly behind `?flags=craft`; PR 3/3 wires `apps/web/src/craft/lookahead.ts` into `worldgen-link.ts` + `workers/render.ts` once `#1193` merges and closes `#1101`).
- **Branch:** `antigravity/feat-1101-craft-lod-lookahead-p2`

## What changed

1. `packages/render/src/terrain/stream.ts`
   - Added optional exported `CraftTileBiasContext` (`{ lookahead: Readonly<CraftLookaheadVector>; viewPos: Pick<RingPos, 'ts0' | 's' | 'u'> }`) and optional final `craftBias?: CraftTileBiasContext | null` parameter on `TileStreamer.update(...)`.
   - When `craftBias` is omitted, `null`, or `craftBias.lookahead.active === false`, `applyCraftTileBias` returns the exact `basePriority` unchanged (zero allocations, exact default radial streaming).
   - When `craftBias.lookahead.active` is true (`?flags=craft` on + flying `>= 25 m/s`), applies `velocityBiasedTilePriority` using float64 `deltaAlong` for tile centers so forward corridor tiles jump ahead of symmetric trailing tiles (both visible and prefetch) while hole-filling fallback roots (`< -5_000`) always remain strictly first.
2. `packages/render/src/terrain/pass.ts`
   - Added `setCraftLookaheadState(state: CraftTelemetry, enabled: boolean)` on `TerrainPass` backed by zero-alloc reusable `#craftTelemetry`, `#craftLookahead`, `#craftPrefetchSlots` (`12` slots), `#craftPrefetchSeen`, and `#craftBiasCtx`.
   - Updated `#updateLookAhead(...)` to compute `#craftLookahead` in place and append up to `CRAFT_LOOKAHEAD_MAX_TILES` (`12`) forward corridor prefetch tiles via `#emitCraftLookahead(...)` within remaining cache headroom whenever `?flags=craft` is active and craft speed `>= 25 m/s`.
   - Passes `this.#craftLookahead.active ? this.#craftBiasCtx : null` to `this.#streamer.update(...)` and resets look-ahead state on `destroy()`.
3. `packages/render/src/frame/renderer.ts`
   - Updated `#applyCraftState()` to forward `(this.#craftState, this.#opts.flags.has(CRAFT_FLAG))` to any pass implementing `setCraftLookaheadState` via structural duck-typing (zero direct `TerrainPass` import).
4. `packages/render/src/terrain/stream.test.ts` & `packages/render/src/craft/wiring.test.ts`
   - Added unit tests proving: (a) exact radial priority identity when `craftBias` is omitted or inactive, (b) forward craft corridor tiles beat symmetric trailing tiles for both visible and prefetch queues while fallback roots stay `< -5_000`, and (c) `Renderer.setCraftState` passes `enabled = true` ONLY when `CRAFT_FLAG` is enabled and `enabled = false` when off.

## Verification

- `pnpm exec biome check` on all 5 touched TS files: **PASS** (`0` errors/warnings)
- `node tools/check/src/cli.ts`: **PASS**
- `pnpm --filter @arcward/render typecheck`: **PASS**
- `pnpm --filter @arcward/render exec vitest run --project node`: **PASS** (`98/98` files, `629/629` tests; `stream.test.ts` `11/11`, `wiring.test.ts` `3/3`, `lookahead.test.ts` `5/5` at `5.77–6.36 µs/frame` normalised via `measureBudget`)
- `pnpm --filter @arcward/web typecheck && pnpm --filter @arcward/web build`: **PASS** (`483` modules)
