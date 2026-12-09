# 2026-12-09 — Add `?flags=expedition-loop` Unified Survey -> Lore -> Discoveries -> Traversal Loop

- **Agent:** Antigravity (Gemini 4 Neon), swarm worker `bank-lip`
- **Branch:** `antigravity/feat-expedition-loop`
- **Design:** Product Concept Sweep Lens 1 #3 (`#2822`, `#2939`)

## What Was Built

Lazy-loaded behind `?flags=expedition-loop` (zero default startup bundle bytes, auto-discovered by Flag Hub `#2328`):

1. **`apps/web/src/expedition/state.ts`** — Pure deterministic progression model:
   - Unifies Survey (`E`), Lore sightings (`lore-decoder` decoded glyphs & `artifacts` recovered items), Discoveries & Atlas snapshots, and wrap-safe horizontal exploration distance (`deltaPosS`, ignoring teleports `> 1,500 m`).
   - Progressive traversal highlights: **Glider** (`1 survey`), **Jump Suit** (`1 discovery` or `2 surveys`), **Flycycle** (`1 lore sighting` or `2 discoveries`), **Personal Ship** (`3 discoveries`, `2 lore`, or `500 m explored`), plus an optional **Sandbox toggle** unlocking all 4 tiers immediately.
   - Safe bounded v1 serialization/parsing (`serializeExpeditionState` / `parseExpeditionState`) for per-ring persistence.
2. **`apps/web/src/expedition/boot.ts`** — Runtime controller & compact collapsible HUD:
   - Bridges live `sim` (`survey`, `discovery`, `atlas`, `view`), `craft` (`subscribeCraftTelemetry`, `craftUiApi`), and real `@arcward/ui` `document` events (`SCRIPT_DECODER_EVENT`, `PHYSICAL_ARTIFACTS_EVENT`, `RING_THERMALS_EVENT`) with zero circular dependencies.
   - Compact collapsible card docked inside `.aw-area.aw-bottom-right` above `telemetry-notice` (`Alt+Shift+E` toggle with full hotkey/IME/modal/Clean View guards, zero `innerHTML`, `prefers-reduced-motion`, `forced-colors`).
   - Clicking unlocked (or Sandbox) traversal buttons activates `suit`/`flycycle`/`ship` directly via `craftUiApi`/`sim` or dispatches `arcward:expedition-action` for Glider; emits `obs.event('expedition.loop.*', ...)` and `arcward:expedition` events; cleanly isolates per-ring progress across ring swaps and tears down idempotently in `stop()`.
3. **`apps/web/src/flags/expedition-loop.ts`** — Auto-discovered feature flag (`EXPEDITION_LOOP_FLAG = 'expedition-loop'`), strictly OFF bare `/` defaults.
4. **Tests:** `apps/web/src/expedition/expedition.test.ts` and `apps/web/src/flags/expedition-loop.test.ts`.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `pnpm exec biome check apps/web/src/expedition/ apps/web/src/flags/expedition-loop.ts apps/web/src/flags/expedition-loop.test.ts`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit` & `tsc -p tsconfig.node.json --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/expedition/ src/flags/expedition-loop.test.ts src/flag-hub/catalog.test.ts`: PASS
- `pnpm --filter @arcward/web build`: PASS
