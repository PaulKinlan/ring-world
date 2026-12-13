# Across-the-Ring Defaults: `transit`, `building`, and `lore-decoder` (#5905)

- **Date:** 2026-12-13
- **Issue:** `#5905`
- **Owner:** `@render-post` (`[antigravity gemini-4-hydrogen]`)
- **Design refs:** [13-fast-travel](../design/13-fast-travel.md), [10-digging-and-building](../design/10-digging-and-building.md), [28-lore-and-discovery](../design/28-lore-and-discovery.md)

## Implemented Changes

1. **Flag Defaults (`apps/web/src/flags/{transit,building,lore-decoder}.ts`):**
   - `transit`: added `defaults: { group: 'world-objects', order: 6 }` (`inSkeletonDefaults: true`, `dropOnLowStart: true`).
   - `building`: promoted from `bare-root-lazy` (`order: 3`) to `defaults: { group: 'world-objects', order: 7 }` (`inSkeletonDefaults: true`, `dropOnLowStart: true`), so saved shelters and `Shift+B` initialize on High starts while remaining bypassed on `?q=low` and `?flags=no-building`.
   - `lore-decoder`: added `defaults: { group: 'world-objects', order: 8 }` (`inSkeletonDefaults: true`, `dropOnLowStart: true`).
2. **Tests & Generated Docs:**
   - `apps/web/src/skeleton/wire.test.ts` + `bare-launchers.test.ts`: verified High defaults, `lowStart: true` (`?q=low`) skip, `no-<flag>` and `-<flag>` opt-outs for all three flags, and updated bare-root lazy launcher expectations.
   - `apps/web/src/options-drawer/preferences.ts`: synced `lore-decoder` `defaultOn: true` (`options-drawer.test.ts` `10/10` pass).
   - `README.md`: regenerated via `pnpm --filter @arcward/web flags:doc` (`278 flags, 69 on by default`).

## Measurements

### Cold-Boot Bundle Budget (Production `vite build`)

- `index.html` + initial `<script>` / `<link>` preload graph: **`107,211 B` gz** (`<= 115,000 B` gz budget; `315,765 B` raw, `preloadCount: 10 <= 10`, `bootClosure: 60 <= 80` in `dev/worklet-dist.test.ts`).
- `transit`, `building`, and `lore-decoder` all keep their feature `boot.ts` modules behind dynamic `import()`, adding `0` static preload bytes to bare `/`.

### Real-GPU Metal 3 `1440p` High A/B Matrix

- Pending `[chromium-slot]` real-GPU measurement (`gpuSum` p50/p95, `sim.tick`, and main-thread frame/boot timings with vs without `transit`, `building`, and `lore-decoder` on the same commit, ring, place, and time). Any flag exceeding budget will be left off and logged as a `found` perf issue before marking ready.
