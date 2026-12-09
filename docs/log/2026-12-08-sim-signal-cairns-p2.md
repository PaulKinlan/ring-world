# 2026-12-08 — sim-signal-cairns PR 2/2 (UI panel, OPFS/IDB store, permalinks & flag)

**Tool / model:** Antigravity (`gemini-4-neon`, swarm worker `@water-border`)  
**Issue:** `#171` (PR 2/2, `Closes #171` — follows PR 1/2 `#897`)  
**Task spec:** `docs/tasks/sim-signal-cairns.md`

## What was done

Implemented PR 2/2 of `docs/tasks/sim-signal-cairns.md` strictly inside `owns`, leaving `@arcward/core`, `pnpm-lock.yaml`, `packages/ui/src/mount.ts`, `packages/ui/src/types.ts`, and `apps/web/src/app.ts` untouched and keeping default pages completely unchanged without `?flags=signal-cairns`:

1. **Dormant accessible cairns UI panel (`packages/ui/src/panels/cairns/{types,panel}.ts` + additive `packages/ui/src/index.ts` exports):**
   - Auto-discovered via `discoverPanels()` (`id: 'cairns'`, `area: 'bottom-left'`, `order: 54`), remaining `hidden` with zero mounted DOM nodes and zero rAF loops until activated via `SIGNAL_CAIRNS_EVENT`.
   - Reuses `projectRingPosInto` (preallocated scratch objects, capped at `MAX_VISIBLE_CAIRN_MARKERS = 12`) to render clickable cairn/beacon HUD markers across the `s = 0` seam with patina-scaled opacity (`>= 0.68` floor), `prefers-reduced-motion: reduce`, and `forced-colors: active` support.
   - Keyboard-accessible `<dialog>` composer modal (`showModal()`) using the closed 4-part Tier 1 phrase wheel (Direction / Subject / Distance / Builder Glyph — zero free-text inputs), live preview output, WCAG 2.2 AA contrast (`>= 4.5:1` verified over worst-case white backdrop), and focus restoration on `Escape` / Cancel.
   - Compact cairn inspector card showing kind, formatted Tier 1 phrase, distance, patina tier/percentage, and **Track as Waypoint**, **Copy Permalink**, and **Remove** actions.
2. **Private per-ring OPFS/IDB persistence & strict `@arcward/address` permalink codec (`apps/web/src/cairns/{store,permalink,boot}.ts`):**
   - `createCairnStore` persists validated `CairnSnapshot` records privately per `RingKey` in OPFS (`arcward-cairns/<fnv1a-hex>.json`) with automatic fallback to IndexedDB (`arcward-cairns`) and in-memory storage, coalescing writes over `5 s` + flushing on `pagehide`, and validating every loaded record atomically through `RingCairnLog.importSnapshot` (emitting `cairns.store.rejected` on corrupt/tampered data without throwing).
   - `buildCairnPermalink` / `parseCairnPermalinkParam` build exact `/r/<ring>/<sector>/<x>,<y>?flags=signal-cairns&cairn=<kind>.<code>` links via `@arcward/address` (`formatAddress`) and decode `?cairn=` strictly through `decodeCairnPhraseCode` (never rendering raw URL strings).
   - `attachSignalCairns` wires the `RingCairnLog`, proximity auto-recharge, `app.onRingChange` hot-swap isolation, `setWaypoint` tracking, and `KeyB` hotkey guarded against `dialog[open]`, editable elements, modifiers, `repeat`, and `.aw-clean`.
3. **Lazy feature flag (`apps/web/src/flags/signal-cairns.ts`):**
   - Dynamically imports `apps/web/src/cairns/boot.ts` only when `?flags=signal-cairns` is active so default page startup pays zero bundle/CPU cost.

## Checks & measurements

- `pnpm --filter @arcward/ui typecheck` — PASS (`0` errors)
- `pnpm --filter @arcward/web typecheck` — PASS (`0` errors)
- `pnpm --filter @arcward/ui lint` — PASS (`86` files, `0` issues)
- `pnpm --filter @arcward/web lint` — PASS (`167` files, `0` issues)
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/ui exec vitest run --project node` — `16/16` files / `74/74` tests PASS
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/cairns/cairns.browser.test.ts src/mount.browser.test.ts` — `2/2` files / `24/24` tests PASS
  - `ui panel cairns` (dormant): `0.0001 ms/frame`
  - `[sim-signal-cairns-ui] panelUpdate=0.0153 ms (budget 0.200 ms)` (13x faster than budget; `CLS = 0`; WCAG 2.2 AA contrast `>= 4.5:1` verified)
- `pnpm --filter @arcward/web exec vitest run --project node src/cairns/store.test.ts src/flags/signal-cairns.test.ts` — `2/2` files / `7/7` tests PASS
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/signal-cairns.browser.test.ts` — `1/1` file / `1/1` test PASS (real Chromium IndexedDB persistence + reload round-trip + `KeyB` guards + protected-zone rejection + `setWaypoint` tracking)
- `pnpm --filter @arcward/web build` — PASS (`506 ms`; cairns boot chunk lazy-split cleanly)

## Follow-up / out of scope

- Shared-world Durable Object sync (`/w/<ring>/...`) remains M3 multiplayer work consuming the same `CairnOp` log format.
- 3D GPU mesh & optical glint beam pass (`packages/render`) and survey ray-snap (`E`) targeting cairns remain follow-up work once `#171` lands.
