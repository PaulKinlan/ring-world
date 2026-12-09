# 2026-12-09 — Fix Sky Trails, Meteor Shower & WebMCP Live HUD Placement

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-sky-trails-meteor-webmcp-hud`
- **Scope:** `apps/web/src/sky-trails/{boot.ts,trails.test.ts}`, `apps/web/src/meteor-shower/{boot.ts,meteors.test.ts}`, `apps/web/src/webmcp/{boot.ts,webmcp.test.ts}`, `docs/log/2026-12-09-fix-sky-trails-meteor-webmcp-hud.md`

## Problems Observed Live on Chrome Apple Metal 3 (`origin/main@8a5a2989`)

Auditing newly merged `?flags=sky-trails` (`#2401`), `?flags=meteor-shower` (`#2403`), and `?flags=webmcp` (`#2400`) on live Chrome Apple Metal 3 (`1440×900`):

1. **`?flags=sky-trails` (`apps/web/src/sky-trails/boot.ts`):** `.aw-st-hud` hardcoded `top: 312px; left: 50%`, floating dead-center across the sky directly over the ring arch.
2. **`?flags=meteor-shower` (`apps/web/src/meteor-shower/boot.ts`):** `.aw-ms-hud` hardcoded `top: 348px; left: 50%`, floating dead-center across the night sky directly over the ring arch and meteor radiant.
3. **`?flags=webmcp` (`apps/web/src/webmcp/boot.ts`):** `.aw-webmcp-pill` used `top: 12px; right: 12px; z-index: 42;`, completely covering the top-right `Share | Saved` pill (`146×31 px` overlap).

## Fixes & Verification

- Moved `.aw-st-hud` to bottom-center (`bottom: 14px; left: 50%; transform: translateX(-50%)`) and `.aw-ms-hud` to `bottom: 52px; left: 50%; transform: translateX(-50%)` (perimeter-docked, clear of sky/arch, non-overlapping even when both are active together).
- Moved `.aw-webmcp-pill` to top-center beneath `COMPASS` (`top: 60px; left: 50%; transform: translateX(-50%)`), leaving `Share | Saved` and `PERFORMANCE` completely unobstructed.
- Pinned all three layouts in `trails.test.ts`, `meteors.test.ts`, and `webmcp.test.ts`.
- Verified live on Chrome Apple Metal 3 (`1440×900`, inspected by eye): `overlaps: []`, `err = 0` across all 3 views, plus `node tools/check/src/cli.ts`, `biome`, `tsc`, `vitest`, and `vite build`.
