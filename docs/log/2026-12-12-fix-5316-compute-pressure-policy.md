# 2026-12-12 — Fix #5316: Allow `compute-pressure=(self)` & guard Compute Pressure policy/permission refusal

**Issue:** #5316  
**Branch:** `antigravity/fix-5316-compute-pressure-policy` (`Closes #5316`)  
**Author:** Antigravity (`hydrogen-l-tf-high`)  
**Scope:**
- `apps/collector/src/headers.ts`, `apps/collector/src/headers.test.ts`, `apps/collector/src/worker.test.ts`
- `apps/web/src/pressure/watch.ts`, `apps/web/src/pressure/watch.test.ts`
- `apps/web/src/pressure/record.ts`, `apps/web/src/pressure/record.test.ts`
- `apps/web/src/pressure-governor/boot.ts`, `apps/web/src/pressure-governor/boot.test.ts`
- `docs/log/2026-12-12-fix-5316-compute-pressure-policy.md`

## Problem

Production telemetry on `arcward.app` (Edge 158, 2026-12-12 05:05Z..11:44Z) recorded repeated `permissions-policy-violation` reports (`policyId: compute-pressure`, `disposition: enforce`) from `watchPressure()` because:
1. Document responses did not send `Permissions-Policy: compute-pressure=(self)`.
2. `watchPressure()` constructed `PressureObserver` and called `observe()` without checking `document.permissionsPolicy?.allowsFeature('compute-pressure')`, `document.featurePolicy?.allowsFeature('compute-pressure')`, or `navigator.permissions.query({ name: 'compute-pressure' })`, and stayed attached to `visibilitychange` when `observe()` rejected without recording `pressure.unavailable`.

## Changes

- **`apps/collector/src/headers.ts`**:
  - Added `['Permissions-Policy', 'compute-pressure=(self)']` to `securityHeaders()` so document navigations allow first-party Compute Pressure API samples (including when telemetry opt-out is active, while keeping static subresources and public social assets untouched, and without adding CSP or Trusted Types per `#4861`).
  - Added `appendPermissionsPolicy()` in `withHeaders()` to merge `compute-pressure=(self)` alongside any pre-existing `Permissions-Policy` directives without overwriting an explicit existing `compute-pressure` directive.
- **`apps/web/src/pressure/watch.ts`**:
  - Exported `PressureUnavailableReason` (`'policy' | 'permission' | 'observe-refused'`), `WatchPressureOptions` (`onUnavailable`), and `isPressurePolicyAllowed(doc)`.
  - Added `permissions` to `PressureEnv` (populated from `navigator?.permissions` in `browserEnv()`).
  - Pre-flighted `isPressurePolicyAllowed(doc)` synchronously before creating `PressureObserver` or attaching `visibilitychange`.
  - Pre-flighted `permissions.query.call(permissions, { name: 'compute-pressure' })` when available, refusing cleanly on `'denied'` and falling through to `observe()` if `permissions.query` rejects/throws (e.g. `TypeError` for unknown `PermissionName`).
  - Handled synchronous/asynchronous `observe()` failures across sources: disconnects, removes `visibilitychange` so retries stop permanently, and fires `onUnavailable` at most once.
  - Preserved silent no-op behavior (never calling `onUnavailable`) when `PressureObserver` is absent (`typeof Ctor !== 'function'` or empty `knownSources`).
- **`apps/web/src/pressure/record.ts` & `apps/web/src/pressure-governor/boot.ts`**:
  - Exported `PRESSURE_UNAVAILABLE_EVENT = 'pressure.unavailable'` in `record.ts` and added optional `env?: PressureEnv` pass-through to `recordPressure()` and `attachPressureGovernor()`.
  - Wired `onUnavailable` to record a single `obs.event('pressure.unavailable', { reason })` when `PressureObserver` exists but policy/permission/observe blocks it.

## Verification

- Targeted Vitest checks before PR open:
  - `pnpm --filter @arcward/collector exec vitest run src/headers.test.ts src/worker.test.ts` -> 2 files, 45/45 passed.
  - `pnpm --filter @arcward/web exec vitest run --project node src/pressure/ src/pressure-governor/` -> 4 files, 39/39 passed.
- Off-GPU strict workspace check (`TURBO_FORCE=true pnpm check --strict --browser=none`) and full uncached strict workspace check (`TURBO_FORCE=true pnpm check --strict`) recorded on the PR.
