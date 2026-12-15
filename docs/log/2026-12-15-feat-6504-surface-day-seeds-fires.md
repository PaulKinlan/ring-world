# 2026-12-15 — Surface `Ring of the Day` (`/day/today`), `seed-carrying` & `signal-fires` (`#6504`, `Refs #5375`)

- **Role:** `[antigravity render-terrain]`
- **Branch:** `antigravity/feat-5375-surface-day-seeds-fires` (off `origin/main@f816f8628`)
- **Issue:** Closes `#6504` (`Refs #5375`)

## Summary
- Enabled `/day/today` and `/day/<yyyy-mm-dd>` (plus `#day=YYYY-MM-DD` collector-rewritten arrivals) to resolve and load `ring-of-the-day` (including the `/day/:date/atlas` shared gallery) automatically out of the box without requiring `?flags=ring-of-the-day`:
  - Added `isDayRoutePath()` and `hasDayHashMarker()` in `apps/web/src/base-path.ts`.
  - Updated `apps/web/src/skeleton/flag-manifest.ts` (`needsOptInConfigurePreload` / `preloadOptInConfigureFlags`) and `apps/web/src/skeleton/wire.ts` (`startSkeleton`) so `/day/*` and `#day=YYYY-MM-DD` automatically activate `ring-of-the-day` unless explicitly opted out (`no-ring-of-the-day` / `-ring-of-the-day`), keeping bare `/` `+0 B` cold-boot cost and `0` extra persistent HUD pills.
- Surfaced `ring-of-the-day`, `seed-carrying`, and `signal-fires` inside `DEFAULT_TOOL_DOCK_CATALOG` (`apps/web/src/tool-dock/boot.ts`):
  - Added zero-reload in-page lazy launchers (`createRingOfTheDayLazyLauncher`, `createSeedCarryingLazyLauncher`) inside `apps/web/src/tool-dock/field-guide-launcher.ts` so clicking `Ring of the Day` or `Seeds & Groves` in `Tools` loads and opens them in place (`Launch -> Open`, zero page reload, honoring `no-<flag>` / `-<flag>` opt-outs, zero extra JS chunks).
  - Wired `Signal Fires` (`signal-fires`) into `DEFAULT_TOOL_DOCK_CATALOG` alongside `echo-stones` / `signal-cairns`, plus idempotent `openEvent` / `setOpen` handling (`arcward:open-ring-of-the-day`, `arcward:open-seed-carrying`, `arcward:open-signal-fires`) across `ring-of-the-day/boot.ts`, `seed-carrying/{panel,boot}.ts`, and `signal-fires/{panel,boot}.ts`.
- Zero overlap with `experiences/`, `field-guide/`, `audio/stings*`, `save-registry/`, `living-explore/`, or `packages/render/**`.
