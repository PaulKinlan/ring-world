# 2026-12-08 obs-exact-address

Tool: Antigravity (Gemini 4 Neon). Task `obs-exact-address`, issue #110, branch
`antigravity/obs-exact-address-1`.

## What I did

- **`packages/obs/src/scrub.ts` & `packages/obs/src/index.ts`:**
  - Stopped scrubbing `/r/<name>` and `/w/<name>` world paths in `scrubText`, `scrubUrl`,
    and `scrubStack` per decision `2026-12-08-obs-record-semantics` (point 5), while
    keeping email scrubbing, query-secret removal, length capping, and origin-relative URL
    reduction intact.
  - Added and exported `scrubContextAddress(address)` for `ObsContext.address`: preserves
    exact canonical shareable world links (`/r/...`, `/w/...`) including their known
    world-address query parameters (`t`, `look`, `alt`, `gen`, `class`, `radius`, `width`,
    `light`, `day`, `g`, `ocean`, `star`, `flags`) without re-encoding commas, while
    stripping origins, fragments, email addresses, and any unknown/secret query
    parameters (and still accepting legacy `seed:...` addresses).
- **`packages/obs/src/hub.ts`:** updated `safeContext` to use `scrubContextAddress`
  instead of `scrubText` so exact world links passed via `startHub` or `hub.setContext`
  survive intact into every sink and `ObsBatch`.
- **`packages/obs/src/consent.ts` & `packages/obs/README.md`:** marked `seedAddress`
  `@deprecated` (kept exported so `apps/web` compiles until migrated) and updated README
  guidance to `formatAddress`.
- **`docs/design/32-telemetry-privacy.md`:** marked TP1 decided by
  `2026-12-08-obs-record-semantics` (point 5) and updated the ring-name & scrubbing
  sections to match.
- **Tests (`scrub.test.ts`, `hub.test.ts`, `hub.browser.test.ts`):** updated and expanded
  Node + Chromium tests verifying exact shareable world links survive scrubbing, hub
  context updates, and network batches while query secrets and emails are stripped.

## Checks & Measurements

- `pnpm --filter @arcward/obs test`: 10 files, 52/52 tests passed (Node + Chromium).
  - `obs.span, no sink`: **`6.79 ns` per call** (vs `50 ns` budget).
- `pnpm --filter @arcward/obs typecheck && pnpm --filter @arcward/obs lint`: PASS (27 files, 0 fixes).
- `pnpm --filter @arcward/web test`: 5 + 1 files, 22 + 6 tests passed (confirming backwards
  compatibility with `apps/web`).
- `node tools/check/src/cli.ts`: layers, imports, determinism, task files PASS.
- Note: full workspace `pnpm check` runs Linux Chromium `packages/render` cleanly on
  GitHub Actions (local macOS `render` `worker.browser.test.ts` hits known issue #141).

## Follow-up outside `owns`

- `docs/tasks/obs-exact-address.md` owns only `packages/obs/**` and
  `docs/design/32-telemetry-privacy.md`. Completing the full end-to-end DoD ("the
  collector stores it unchanged; `pnpm logs errors` prints it") also requires follow-up
  updates in `apps/collector/src/lib/privacy.ts` (`scrubAddress` currently hashes `/r/`
  ring names and strips query parameters) and `apps/web/src/app.ts` (currently calls
  `seedAddress` instead of `formatAddress`). Filed unassigned `found` issue #195 and used
  `Refs #110` on this PR so #110 stays open until the collector/web wiring lands.

## Review round 1

- Addressed Copilot thread `PRRT_kwDOWKvz287BAZT7`: added shared `scrubEmails` helper in
  `packages/obs/src/scrub.ts` that decodes percent-encoded ASCII bytes into an index-mapped
  view (mapping non-ASCII UTF-8 bytes to a delimiter so multi-byte sequences stay intact
  and never throwing on malformed escapes) and applied it across `scrubText` (and `scrubUrl`),
  `scrubContextAddress` path segments and retained query values, and `scrubStack`.
- Addressed Copilot thread `PRRT_kwDOWKvz287BAZUV`: removed the 500-character slice from
  canonical `/r/` and `/w/` world links (and legacy `seed:` addresses) in
  `scrubContextAddress` so long percent-encoded Unicode ring names (e.g. 56 × `界`, 507+
  chars) survive intact; `splitBatches` already enforces `OBS_MAX_BATCH_BYTES`.
- Added regression tests in `packages/obs/src/scrub.test.ts` covering encoded emails
  (`%40`, `%2B`, `%2E`), adjacent UTF-8 escapes (`%E7%95%8C`), malformed `%ZZ`,
  `scrubText`/`scrubUrl`/`scrubStack`, and 56-`界` canonical links.
