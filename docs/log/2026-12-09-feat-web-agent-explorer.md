# 2026-12-09 — Live In-World AI Agent Explorer Companion & Perception HUD (`?flags=agent-explorer`)

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-web-agent-explorer`
- **Scope (6 new files, 100% file-disjoint; zero `packages/core`, `pnpm-lock.yaml`, `flag-hub`, `webmcp`, or `live-presence` edits):**
  - `apps/web/src/agent-explorer/types.ts` — Companion archetypes (`Scout` / walk `explorer`, `Surveyor` / `flycycle`, `Glider` / `ship`), goal types (`landmark`, `follow`, `high_peak`, `orbit_horizon`), `MAX_AGENT_COMPANIONS = 3`, `MAX_REASONING_ENTRIES = 3`, collision-free hotkey `Alt+Shift+G` (`KeyG`), and exact `ExplorerAvatarsBridgeDetail` matching `ExplorerAvatarsPass` (`#2435`).
  - `apps/web/src/agent-explorer/engine.ts` — Autonomous 1–3 AI companion simulator running real `@arcward/sim` `agent-api` (`createWorld`, `setRing`, `createAutopilotState`, `stepAutopilot`, `observeSurroundings`, `sampleLocalGrid`, `scoutCandidates`) over cached `@arcward/worldgen` `RingContext`/`groundFor` terrain with wrap-safe ring motion, terrain/AGL following, capped deterministic reasoning ticks, and throttled `17×17` perception updates.
  - `apps/web/src/agent-explorer/lens.ts` — Pure-CPU Canvas2D `17×17` ego-oriented Perception Lens (`renderPerceptionGridCanvas`) visualizing surface biome/elevation relief, impassable slope slashes, gold/cyan/violet radar overlays, and center AI heading chevron.
  - `apps/web/src/agent-explorer/boot.ts` — WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant collapsible drawer & bottom-center trigger pill (`AI Companions · Alt+Shift+G`, clear of `.aw-bottom-left` `mode`/`time` and top-right panels), capture-phase `Escape` close, editable/IME/modal/Clean View guards, `prefers-reduced-motion` & `forced-colors`, live `EXPLORER_AVATARS_EVENT` (`arcward:explorer-avatars`) bridge with `clear: true` on `stop()` / `onRingChange`, and solo-only wrap-safe Jump-to-Agent / Ride-Along Camera strictly disabled on `/w/` shared worlds (AG3).
  - `apps/web/src/flags/agent-explorer.ts` — Cold-boot-diet-safe lazy `FeatureFlag` (`?flags=agent-explorer`) with zero static heavy-package value imports, auto-discovered by Flag Hub.
  - `apps/web/src/agent-explorer/agent-explorer.test.ts` — Full Node unit & DOM lifecycle suite covering 1–3 spawn cap, real `@arcward/sim` autopilot + perception across all 4 goals, `17×17` Canvas2D lens rendering, hotkey/Clean-View guards, capture-phase `Escape`, solo vs `/w/` AG3 teleport enforcement, ring hot-swap, and `stop()` teardown.

## Verification

- `pnpm exec biome check apps/web/src/agent-explorer/ apps/web/src/flags/agent-explorer.ts`: PASS (`6` files, `0` issues).
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (`0` errors).
- `node tools/check/src/cli.ts`: PASS (all `14` repo checks including `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`).
- `pnpm --filter @arcward/web exec vitest run --project node src/agent-explorer/agent-explorer.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: **4/4 files, 15/15 tests PASS** (`1.26 s`, incl. cold-boot bundle-diet check).
- `pnpm --filter @arcward/web build`: PASS (`1,386` modules, `993 ms`).
