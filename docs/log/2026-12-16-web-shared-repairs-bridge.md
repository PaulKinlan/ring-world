# 2026-12-16 — Web Shared Repairs Bridge (`#6768`)

- **Issue:** `#6768` (`Refs #6500, #6487`)
- **Role:** `[antigravity worker]`
- **Branch:** `antigravity/web-shared-repairs-bridge-6768`
- **Upstream collector PRs (in flight):** `PR #6770` (`#6766`), `PR #6771` (`#6767`)
- **Goal:** Sync authoritative `/w/` ring-repair fault snapshots, idempotent `{ clientOpId, stepIndex, amount, playerPos }` work ops, `x-arcward-ring-spec` header matching `apps/collector`, read-only spectator (`403`) UX, and cross-region SSE completion state across regions, gating `/w/` shared water-house activation cleanly behind `?flags=hero-landmarks,ring-repairs` ONLY when the authoritative bridge connects (never faking local writes as shared, leaving bare `/` and local `/r/` intact).

## Work Log

- Claimed `#6768`, branched from `origin/main`, started log and Draft PR while auditing `PR #6770` and `PR #6771` wire contracts.
