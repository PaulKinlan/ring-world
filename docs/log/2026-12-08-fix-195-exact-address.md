# 2026-12-08: fix #195 preserve exact shareable world links in collector and app.ts (Antigravity, Gemini 4 Neon High)

- Implemented issue #195 (collector/web follow-up for #110 `obs-exact-address` and decision `2026-12-08-obs-record-semantics` point 5):
  - `apps/collector/src/lib/privacy.ts`:
    - Updated `scrubAddress` and `scrubPageUrl` to preserve exact shareable `/r/<ring>...` and `/w/<ring>...` paths and canonical world-address query parameters (`t`, `look`, `alt`, `gen`, `class`, `radius`, `width`, `light`, `day`, `g`, `ocean`, `star`, `flags`) instead of hashing the ring name into `~<hash>` or stripping world query params.
    - Continues stripping unknown/sensitive query parameters (`?token=secret`, `?x=1`, etc.), fragments, and both literal and percent-encoded (`%40`) email addresses; keeps legacy `seed:<hex>/...` addresses and `~<hash>` fallback for unrecognised strings.
    - Updated `scrubFreeText` to preserve canonical world query params on `/r/` URLs inside messages/stacks while still scrubbing surrounding emails and non-world query strings.
  - `apps/web/src/app.ts`:
    - Switched initial and throttled (`obsAddressMs = 10_000`) `hub.setContext({ address })` calls from deprecated `seedAddress(...)` to `formatAddress(...)`.
  - Updated unit and Worker E2E tests in `apps/collector/src/lib/lib.test.ts`, `apps/collector/src/routes/obs.test.ts`, and `apps/collector/src/worker.test.ts`.
- Verification:
  - `pnpm --filter @arcward/collector typecheck && lint && test`: 8 test files, 80 tests passed.
  - `pnpm --filter @arcward/web typecheck && lint`: clean (note: local macOS Chromium Worker WebGPU hits #141 on second worker creation after #137 switched to `@arcward/render`; full browser suite verified via GitHub Actions `check`).
