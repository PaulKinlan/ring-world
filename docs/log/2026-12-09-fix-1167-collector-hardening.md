# 2026-12-09 — Harden `@arcward/collector` reports rate-limiting, `scrubFreeText`, `RateLimiter`, and world-link methods (`#1167`)

- **Tool / model:** `[antigravity gemini-4-neon]` (`markings-ui` swarm worker)
- **Branch:** `antigravity/fix-collector-hardening`
- **Issue:** `Closes #1167`

## What was done

Audited `apps/collector/src/**` and resolved four concrete hardening gaps via red -> green TDD:

1. **Per-client rate limiting on `POST /_/reports` (`apps/collector/src/routes/reports.ts`, `reports.test.ts`):**
   - Added a `RateLimiter(30, 0.5)` keyed by `CF-Connecting-IP` (falling back to `'default'`) returning `429` (`{ error: 'rate limited' }`, `Cache-Control: no-store`) once exhausted, stopping runaway browser crash/intervention loops from flooding D1 while preserving opt-out (`204` without consuming tokens) and schema validation order.
2. **Eliminated `\0URL${idx}\0` placeholder sentinel collision in `scrubFreeText` (`apps/collector/src/lib/privacy.ts`, `lib.test.ts`):**
   - Replaced placeholder insertion + second-pass regex replacement with a direct single-pass `URL_IN_TEXT.exec` scanner so untrusted text containing literal `\0URL0\0` or `\0URL99\0` can never collide with or spoof scrubbed URLs.
3. **Hardened `RateLimiter.take` against clock skew and non-finite timestamps (`apps/collector/src/lib/rate-limit.ts`, `lib.test.ts`):**
   - Clamped elapsed refill time with `Math.max(0, (safeNow - b.at) / 1000)`, guarded non-finite `now`, and prevented `b.at` from regressing backward so backward clock jumps never drain tokens or poison the bucket with `NaN`.
4. **Hardened prototype lookup and world-link HTTP methods (`apps/collector/src/og/moderate.ts`, `router.ts`, `moderate.test.ts`, `worker.test.ts`):**
   - Guarded `STAR_COLORS[starClass]` lookup with `Object.hasOwn`.
   - Rejected non-`GET`/non-`HEAD` requests to `/r/*` and `/w/*` with explicit `405` (`Allow: GET, HEAD`, `Cache-Control: no-store`) instead of forwarding request bodies to `env.ASSETS.fetch`, and added `Cache-Control: no-store` to `/assets/surfaces/` `405` responses.

## Verification

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `pnpm --filter @arcward/collector run typecheck`: PASS.
- `pnpm --filter @arcward/collector run lint`: PASS (`52` files, `0` issues).
- `pnpm --filter @arcward/collector run test`: **14/14 files, 144/144 tests PASS** (`2.99 s`, including `worker.test.ts` 24/24, `admin-worker.test.ts` 21/21, `worker-prod.test.ts` 2/2).
