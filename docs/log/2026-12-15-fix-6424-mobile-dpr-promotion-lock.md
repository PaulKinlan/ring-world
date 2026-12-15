# 2026-12-15 — Fix mobile 0.30x double-downscale blur and 120->60Hz ProMotion DPR lock (#6424)

Refs #5374, Closes #6424.

## Root causes
1. **Compounding 0.30x double-downscale blur (`apps/web/src/mobile/quality/apply-tier.ts`, `governor.ts`):**
   - `QUALITY_TIERS.laptop` lets `DynamicResolution` scale the internal render target down to `0.60` of backing framebuffer pixels.
   - Because `applyTier` used `GOVERNOR_DEFAULTS.minScale = 0.50`, `boot.dpr` could step down to `0.50` while internal scaling sat at `0.60`, producing `0.50 * 0.60 = 0.30x` CSS pixels (e.g. `253x117` internal pixels on a landscape `844x390` `3x` phone, ~1% of physical screen pixels).
2. **One-shot 120->60Hz ProMotion lock and 5-minute probe lockout:**
   - `apply-tier.ts` ran `REFRESH_PROBE_FRAMES` (`30` rAF frames) only once at startup. If a `120 Hz` device later shifted to `60 Hz` (`16.7 ms`, e.g. Low Power / thermal cap), `upBelowMs` remained stuck at `14 ms`, resetting `goodMs` on every `16.7 ms` window so recovery never occurred.
   - `GOVERNOR_DEFAULTS.maxProbeHoldMs` allowed exponential failed-probe backoff up to `300_000 ms` (5 minutes).

## Changes
- `apps/web/src/mobile/quality/governor.ts`:
  - Capped `GOVERNOR_DEFAULTS.maxProbeHoldMs` at `60_000 ms` (`60 s`).
  - Added `minScale` getter and `setMinScale(minScale)` on `ResolutionGovernor` so dynamic backing floors lift cleanly without overscaling above `maxScale`.
  - Updated `setRefreshMs(refreshMs)` to clear stale failed-probe lockout (`upBlockedUntil`, `probeHoldMs`, `probing`) when display cadence slows and `upBelowMs` rises.
- `apps/web/src/mobile/quality/apply-tier.ts`:
  - Exported `DYNRES_BACKING_MIN_SCALE = 0.8` and `REFRESH_REPROBE_MS = 15_000`.
  - Enforced `minScale = 0.8` (`0.8 * 0.60 = 0.48x` CSS floor, `2.56x` more pixels than `0.30x`) whenever `DynamicResolution` is active (`render-hifi` / `taa` without `no-render-hifi`, or once `render.dynres` / `render.tier-heavy` arrives), lifting any early-Floored DPR immediately while keeping the legacy `0.5` fallback under `?flags=no-render-hifi`.
  - Replaced one-shot startup rAF timing with cancelable generation-guarded `startRefreshProbe()` / `cancelRefreshProbe()`, re-probing on `visibilitychange` (`visible`) and every `REFRESH_REPROBE_MS` (`15 s`) with obs emission throttled to `>= 0.5 ms` cadence shifts.
- `apps/web/src/mobile/quality/governor.test.ts` & `apps/web/src/mobile/quality/apply-tier.test.ts`:
  - Added unit tests covering `maxProbeHoldMs === 60_000`, `setMinScale` lifting, `0.8` vs `0.5` `no-render-hifi` floor enforcement, `120 -> 60 Hz` periodic and `visibilitychange` rAF re-probe recovery, obs de-duplication, and probe cancellation on `hidden` and teardown.

## Verification
- Stage 1 off-GPU checks (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`, `0` Chromium): recorded on PR #6426 head.
