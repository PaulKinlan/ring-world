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
   - `tools/check/src/ratchets/default-flags-ceiling.ts`: raised `MAX_DEFAULT_ON_FLAGS` from `69` to `71` (coordinator-approved `#14687` for `transit` + `lore-decoder`; `building` was already counted in `69`).
   - `README.md`: regenerated via `pnpm --filter @arcward/web flags:doc` (`278 flags, 69 on by default` -> `71` unique default flags across `SKELETON_DEFAULT_FLAGS` + `bare-root-lazy`).

## Measurements

### Cold-Boot Bundle Budget (Production `vite build`)

- `index.html` + initial `<script>` / `<link>` preload graph: **`107,211 B` gz** (`<= 115,000 B` gz budget; `315,765 B` raw, `preloadCount: 10 <= 10`, `bootClosure: 60 <= 80` in `dev/worklet-dist.test.ts`).
- `transit`, `building`, and `lore-decoder` all keep their feature `boot.ts` modules behind dynamic `import()`, adding `0` static preload bytes to bare `/`.

### Real-GPU Metal 3 `1440p` High A/B Matrix

- **Hardware & Target:** Apple `metal-3` (headless Chrome for Testing `159.0.8154.6`, `isSoftwareAdapter: false`, `timestamp-query: true`), viewport `1440x900 @ DPR 2` (`2880x1800` output, `2429x1518` settled internal, `capPixels: true`), scene `macbook-great-bare-high` (`/r/amber-hollow?class=great&t=0.5`, `high`, `5 s` duration) on merged branch `ef0de34c3`.
- **Single-Browser Interleaved `ABBA` + Per-Flag Isolation (`macbook-great-bare-high`):**

| Variant | `gpuSum` p50 (ms) | `gpuSum` p95 (ms) | `gpu.frame` p50 / p95 (ms) | `sim.tick` p50 / p95 (ms) | `ui.update` p50 (ms) | `firstFrameMs` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline-1` (`no-transit,no-building,no-lore-decoder`) | 12.239 | 15.552 | 8.159 / 10.169 | 0.165 / 0.510 | 0.086 | 92.83 |
| `baseline-2` (`no-transit,no-building,no-lore-decoder`) | 13.744 | 18.348 | 10.166 / 12.655 | 0.170 / 0.448 | 0.054 | 128.08 |
| `only-transit` (`no-building,no-lore-decoder`) | 11.596 | 13.967 | 7.577 / 9.518 | 0.179 / 0.540 | 0.091 | 89.51 |
| `only-building` (`no-transit,no-lore-decoder`) | 8.549 | 14.352 | 7.913 / 11.564 | 0.174 / 0.471 | 0.054 | 141.71 |
| `only-lore-decoder` (`no-transit,no-building`) | 8.279 | 10.794 | 7.140 / 8.209 | 0.166 / 0.357 | 0.054 | 97.89 |
| `all-on-1` (`transit` + `building` + `lore-decoder`) | 12.467 | 15.351 | 8.580 / 10.703 | 0.169 / 0.399 | 0.104 | 136.41 |
| `all-on-2` (`transit` + `building` + `lore-decoder`) | 8.094 | 14.375 | 7.209 / 11.133 | 0.176 / 0.436 | 0.098 | 115.85 |

- **Production `/` Cold-Boot & 3s Settle (`apps/web/dist`, `1440x900 @ DPR 2` Metal 3, `0` console/page errors):**
  - `baseline-off` (`/?q=high&flags=no-transit,no-building,no-lore-decoder`): `75` resources, `3,951,946 B` decoded, `domContentLoaded=31.64 ms`, `longTasks=2 (333 ms)`.
  - `only-transit`: `78` resources (`+3`), `4,015,937 B` (`+64.0 KB` lazy decoded), `domContentLoaded=33.06 ms`, `longTasks=0 (0 ms)`.
  - `only-building`: `77` resources (`+2`), `4,021,974 B` (`+70.0 KB` lazy decoded), `domContentLoaded=31.00 ms`, `longTasks=1 (74 ms)`.
  - `only-lore-decoder`: `77` resources (`+2`), `3,995,721 B` (`+43.8 KB` lazy decoded), `domContentLoaded=27.96 ms`, `longTasks=0 (0 ms)`.
  - `all-three-on` (`/?q=high` defaults): `82` resources (`+7`), `4,129,740 B` (`+177.8 KB` lazy decoded), `domContentLoaded=31.14 ms`, `longTasks=0 (0 ms)`.
- **Decision:** All three flags (`transit`, `building`, `lore-decoder`) stay **ON by default** at High quality (`gpu.frame` p50 `7.209–8.580 ms`, zero GPU regression vs `8.159–10.166 ms` baseline; `sim.tick` p50 `0.166–0.179 ms <= 2 ms`; initial eager preload graph unchanged at `107,211 B` gz `<= 115,000 B`, `preloads=10`).
