# 2026-12-08 — Fix `ui,web/artifacts` standalone `readView`, WCAG marker specificity, AudioContext lifecycle, and `loadRing` placement race (`Closes #1023`)

Tool / model: `antigravity gemini-4-neon` (`testkit-fix` worker).

## What I did

Audited newly merged PR #1004 (`#194` `packages/ui/src/panels/artifacts/**`, `apps/web/src/artifacts/**`, `apps/web/src/flags/physical-artifacts*`), filed `#1023`, and fixed all 4 concrete bugs with Chromium regression tests:

1. **Standalone `?flags=physical-artifacts` `readView` fallback (`packages/ui/src/panels/artifacts/{types,panel}.ts`, `apps/web/src/artifacts/boot.ts`):**
   - Added optional `readView?: ((out: ViewState) => boolean) | null` to `PhysicalArtifactsPanelDetail`.
   - `boot.ts` supplies a reusable lock-free `readView` (`app.readLiveView()` -> `app.readCurrentView?.()` -> cached `lastViewPos`/`lastViewLook`, `DEFAULT_FOV_RAD = 1.2`, returning `false` when `stopped`) on active updates and clears with `readView: null` on `stop()`.
   - `panel.ts` falls back `api.readViewSnapshot ?? eventReadView` in `readPose()`, `frame()`, and `syncLoop()`, so projected bottle and chime markers render cleanly even when `?flags=ui-atlas-and-waypoints` is not enabled.
2. **`.aw-ui button` CSS specificity & `.aw-clean` (`packages/ui/src/panels/artifacts/panel.ts`, `apps/web/src/artifacts/boot.ts`):**
   - Raised specificity of `.aw-artifact-marker`, hover, `[data-kind="chime"]`, `[data-audible="true"]`, and `.aw-artifact-submit` via `.aw-ui button.aw-artifact-*` so `.aw-ui button` never overrides the opaque `rgb(10 13 20 / 0.92)` WCAG 2.2 AA marker background (`>= 4.5:1` over sunlit white), `999px` pill radius, or primary CTA accent styling.
   - Added `html.aw-clean .aw-artifact-markers-layer` and checked `doc?.documentElement?.classList?.contains('aw-clean')` in `shouldIgnoreArtifactHotkey`.
3. **`AudioContext` resume/throw lifecycle & `onRingChange` cleanup (`apps/web/src/artifacts/boot.ts`):**
   - Re-publishes after `ctx.resume()` resolves so `muted` updates from `true -> false` immediately once audio unlocks; closes `ownedAudioCtx` if `startChimeAudio` throws.
   - `onRingChange` immediately mutes `chimeAudio?.setParams({ gain: 0 })` and resets `lastAudibleId`, `lastStatus`, `lastSpeedMps`, `lastViewTimeMs`, `lastSimTimeS`, `lastSimTick`, and `lastViewLook`.
4. **Async `loadRing` early-placement preservation, O(1) lookup, `NotFoundError` duck-type, and stale composer status (`apps/web/src/artifacts/{boot,store}.ts`, `packages/ui/src/panels/artifacts/panel.ts`):**
   - `loadRing` preserves any local placements made while `store.load(...)` is in flight (deduplicating against already-persisted snapshot ops).
   - `openComposer()` clears stale `.aw-artifact-status` text and `data-kind` before reopening the modal dialog.
   - Replaced `log.exportSnapshot()` full-clone lookup in `track-waypoint` / `copy-permalink` with O(1) `log.get(detail.id)`, and duck-typed `NotFoundError` via `err.name` in `store.ts`.

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `@arcward/ui` `typecheck` & `lint` (`99` files, `0` issues): PASS
- `@arcward/web` `typecheck` (browser + node), `lint` (`188` files, `0` issues), & `vite build` (`858 ms`): PASS
- `@arcward/ui` Node (`src/panels/artifacts/artifacts.test.ts`): **1/1** file, **3/3** tests PASS
- `@arcward/ui` Chromium isolated (`src/panels/artifacts/artifacts.browser.test.ts`): **1/1** file, **5/5** tests PASS (`panelUpdate=0.0007 ms` vs `0.200 ms` budget)
- `@arcward/web` Node (`src/artifacts/store.test.ts`, `src/flags/physical-artifacts.test.ts`): **2/2** files, **7/7** tests PASS
- `@arcward/web` Chromium isolated (`src/flags/physical-artifacts.browser.test.ts`): **1/1** file, **3/3** tests PASS
