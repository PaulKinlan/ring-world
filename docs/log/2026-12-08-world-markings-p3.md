# 2026-12-08 — `world-markings` PR 3/3 (`Closes #172`): Dormant Stamp & Stencil Kit UI, Private OPFS/IDB Persistence, Render MessagePort Bridge, and `?flags=world-markings`

- **Tool / model:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Issue:** `Closes #172` (PR 3/3 of `docs/tasks/world-markings.md`, completing `#172` right behind PR #972 `packages/sim/src/markings/**` and PR #1009 `packages/render/src/world-markings/**`)
- **Branch:** `antigravity/feat-172-world-markings-p3`

## Summary of Changes

1. **Dormant Stamp & Stencil Kit UI panel (`packages/ui/src/panels/world-markings/{types,panel,markings.test,markings.browser.test}.ts` + additive `packages/ui/src/index.ts` & `packages/ui/src/mount.browser.test.ts`):**
   - Auto-discovered panel (`id: 'world-markings'`, `area: 'bottom-left'`, `order: 58`), completely dormant (`hidden`, zero child DOM nodes, zero rAF) until `?flags=world-markings` activates it via `WORLD_MARKINGS_EVENT`.
   - Emits `{ type: 'ready' }` handshake on mount so late-mounted `mountUi` replays active state cleanly (`#959`-safe).
   - Mounts `<dialog class="aw-markings-dialog">` directly on `.aw-ui` (`pointer-events: auto`, removed in `destroy()`, avoiding `.aw-panel`'s `backdrop-filter` containing block per `#988`) and handles `Escape` directly on `<dialog>` before `.aw-ui`'s `onOverlayKey` can swallow it.
   - Closed zero-moderation Stamp & Stencil Kit (zero `<input type="text">` / `<textarea>` per `22-multiplayer.md` MP2): 16 motifs (8 Explorer Marks + 8 Builders' Script Glyphs) with inline vector SVG icons, 6 mineral pigments (`ochre`, `chalk`, `charcoal`, `copper-oxide`, `iron-red`, bioluminescent cave `spore-ink`) with visible names, finish labels, and descriptive `aria-label` attributes (never relying on color alone), size slider (`0.20..1.50 m`), rotation presets (`-45° / 0° / +45°`), **Stamp Surface**, and **Erase Nearest** actions.
   - WCAG 2.2 AA contrast (`>= 4.5:1` over worst-case white backdrop), `prefers-reduced-motion: reduce`, and `forced-colors: active` compliant; zero `@arcward/sim`/`@arcward/render` imports and zero edits to `mount.ts` or `types.ts`.

2. **Private per-`RingKey` OPFS/IDB/memory persistence (`apps/web/src/world-markings/{store,store.test}.ts`):**
   - Private browser-local storage cascade: OPFS (`arcward-world-markings/<hash>.json`) -> IndexedDB (`arcward-world-markings`) -> in-memory fallback.
   - Coalesced writes (`5 s` debounce default) with `pagehide` flush; atomic validation via `@arcward/sim`'s `RingMarkingLog.importSnapshot`; never throws or rejects on unavailable, blocked, quota-exceeded, or corrupt storage; emits `markings.store.rejected` telemetry on corrupt/tampered data.

3. **Zero-`@arcward/core` render-worker `MessagePort` bridge (`apps/web/src/world-markings/{render-bridge,render-bridge.test}.ts` + additive `apps/web/src/workers/render.ts`):**
   - Transfers a dedicated `MessagePort` (`{ __arcwardWorldMarkingsPort: true, port }`) into `apps/web/src/workers/render.ts` via `flag.configure(boot)` only when `?flags=world-markings` is enabled.
   - `attachWorldMarkingsRenderBridge` composes onto `linkWorldgen(...)` hooks in `render.ts`, forwarding `WorldMarkingRenderItem` batches from `@arcward/render` directly into `WorldMarkingsPass.setMarkings(...)`, replaying the latest batch across WebGPU device recovery (`onPasses`), and isolating/clearing markings across ring switches (`onRing`).

4. **Main-thread coordinator & lazy feature flag (`apps/web/src/world-markings/boot.ts`, `apps/web/src/flags/world-markings{.ts,.test.ts,.browser.test.ts}`):**
   - Lazy `import('../world-markings/boot.ts')` inside `apps/web/src/flags/world-markings.ts` keeps default pages at zero bundle/CPU/GPU overhead.
   - Wires collision-free `KeyX` hotkey guarded via `apps/web/src/keyboard-guards.ts` (`isEditableKeyTarget`, `hasOpenModalDialog`), modifiers, `repeat`, `defaultPrevented`, and `.aw-clean`.
   - Connects real `@arcward/sim` (`RingMarkingLog`, `sampleMarkingSurface`, `validateMarkingPlacement`) + `@arcward/worldgen` (`featuresNear` protected-landmark exclusion) + `@arcward/render` (`WorldMarkingRenderItem`) + `obs` (`markings.place`, `markings.remove`, `markings.rejected`, `markings.store.rejected`).

## Verification & Measurements

- **Static checks:** `node tools/check/src/cli.ts` PASS (`layers, imports, determinism, task files, wgsl`).
- **`@arcward/ui`:**
  - `typecheck` (`0` errors) & `lint` (`99` files, `0` issues): PASS.
  - Full Node + Chromium Vitest suite: **44/44** files, **241/241** tests PASS.
  - Measured UI panel budget (`markings.browser.test.ts`, `mount.browser.test.ts`):
    - Active panel update: **`0.0015 ms`** (budget `< 0.200 ms`, `10×` CI guard `< 2.0 ms`), **`CLS = 0`**.
    - Dormant panel per-frame cost: **`0.0001 ms/frame`**.
- **`@arcward/web`:**
  - `typecheck` (browser + node, `0` errors), `lint` (`189` files, `0` issues), and `vite build` (`383 ms`, lazy `boot` chunk + `1.57 kB` `render-bridge` chunk): PASS.
  - Node Vitest (`src/world-markings/` + `src/flags/world-markings.test.ts`): **3/3** files, **9/9** tests PASS.
  - Chromium E2E (`src/flags/world-markings.browser.test.ts`): **1/1** file, **1/1** test PASS (async late-mount ready handshake, `KeyX` guards, 25 m protected zone rejection, stamp -> MessagePort bridge -> IDB reload -> erase round-trip).
- **Real Apple Metal 3 Hardware Verification (Chrome for Testing `channel: 'chromium'`, `vendor: "apple"`, `arch: "metal-3"`):**
  - Default page (flag OFF): `.aw-p-world-markings` confirmed dormant (`hidden: true`, `0` child nodes).
  - `?flags=world-markings` (`1280×720`, `high`): `firstFrame = 250 ms`, **`0` HUD overlaps**, `KeyX` opens Stamp & Stencil Kit, stamping `Star` (`glyph-star`) in `Spore Ink` (`1.40 m`) succeeds onto real terrain, `Escape` closes modal cleanly, live projected decal visually confirmed on sloped rock ridge with mineral-stipple edges and zero z-fighting, **`gpu.world-markings` `p50 = 0.031 ms`** (`count = 69`, `obsErrors = []`).
  - Combined `?flags=render-hifi,digging,world-markings` (`1920×1080`, `high`): persisted `Star` in `Spore Ink` reloaded automatically from private OPFS/IDB (`badge = "1"`), visually confirmed rendered on Metal 3 alongside M1.5 HiFi + Digging at `60 fps`, **`0` HUD overlaps**, **`0` console/page/WebGPU/obs errors**, and **Erase Nearest** cleanly cleared the marking (`badge = "0"`).
