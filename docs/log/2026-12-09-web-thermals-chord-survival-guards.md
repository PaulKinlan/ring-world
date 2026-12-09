# 2026-12-09 — Hardening `thermals`, `chord-drive`, and `survival` Web Bridges

Tool / Model: `[antigravity gemini-flash-next]`

## What I did

Audited and hardened `apps/web/src/thermals/boot.ts`, `apps/web/src/chord-drive/boot.ts`, and `apps/web/src/survival/{boot,audio}.ts` (alongside their existing test suites) for hotkey/a11y parity, non-finite/negative telemetry safety, exception isolation, and ring-swap/teardown cleanliness, with zero edits outside these 3 feature folders and this log file.

- **Fixed minimal-document hotkey lockout across all 3 bridges (`apps/web/src/{thermals,chord-drive,survival}/boot.ts`)**:
  - Replaced `doc.querySelector?.('.aw-ui.aw-clean') !== null` (which evaluated to `true` when `doc.querySelector` was undefined on minimal `EventTarget` mocks) with `typeof doc.querySelector === 'function' && doc.querySelector('.aw-ui.aw-clean') !== null`.
- **`apps/web/src/survival/audio.ts` + `audio.test.ts`**:
  - Removed the redundant second `if (!hasAir && !currentParams.pressurized) return;` check in `fireCue` that made `INTERNAL_SURVIVAL_CUES` (`visor-seal`, `pressurize`, `stamina-recover`, `hypothermia-chime`) unreachable when unpressurized in vacuum.
  - Wrapped `dispatchDocEvent`, `opts.createAudio`, `handle.{setVolume,setActive,setParams,triggerCue}`, and `a11ySub` (`if (stopped) return;`) against post-stop updates or host errors, guarded cooldown windows against backward clock jumps, and cleared `lastCueMs` + `resumeAfterSwap` on `stop()`.
- **`apps/web/src/survival/boot.ts` + `boot.test.ts`**:
  - Extracted `dispatchDocEvent` (`CustomEvent` fallback + `try/catch`) and `safeObsEvent`, guarded `setVisible`/`toggleVisible` + `onKeyDown` when stopped/inactive, validated `InventoryActionDetail` `slotIndex` (non-negative integer) and `quantity` (positive finite), and isolated `readCurrentView`, `getGroundHeightM`, `audioBridge.{sync,triggerActionCue,onRingSwap,stop}`, and `onRingChange` (`!next`).
- **`apps/web/src/thermals/boot.ts` + `boot.test.ts`**:
  - Validated `intervalMs` finiteness before clamping (`NaN` no longer reaches `setInterval`), checked `spec.circumferenceM > 0`, guarded `repairedMask` (`Number.isFinite`), guarded `nowMs()` against `NaN`/clock rewinds, and wrapped async `featuresNear` (`progressiveInit`), `collectThermalColumns`, `heightAt`, `getGroundHeightM`, `readLiveView`, `obs.event`, and `doc.dispatchEvent` in clean `try/catch` blocks.
- **`apps/web/src/chord-drive/boot.ts` + `chord-drive.test.ts`**:
  - Isolated `ringContext`, `sampleCoarse`, `getGroundHeightM`, `readPose`, `obs.event`, and `dispatchHud`; sanitized `NaN` `look` arrays to `[0, 0]`; validated `sim.on('view')` `mode`; validated `next.spec` / `next.spawn` in `onRingChange` while clearing stale `scratchPlan.valid` + `lastDetail`; and guarded `pollTimer` + `engage` on `circumferenceM > 0`.

## Verification

- `pnpm exec biome check apps/web/src/thermals/ apps/web/src/chord-drive/ apps/web/src/survival/ docs/log/2026-12-09-web-thermals-chord-survival-guards.md`
- `pnpm --filter @arcward/web exec vitest run --project node src/thermals/boot.test.ts src/chord-drive/chord-drive.test.ts src/survival/audio.test.ts src/survival/boot.test.ts`
- `pnpm --filter @arcward/web exec vitest run --project node`
- `node tools/check/src/cli.ts`
- `pnpm turbo run typecheck lint --affected`
- `pnpm --filter @arcward/web build`
