# Sidekick web `@selected` request and numeric bounds projection (#7299)

Implemented `#7299` strictly inside `apps/web/src/sidekick/` (with `#7297` already merged on `main`).

## What changed

- `apps/web/src/sidekick/capabilities.ts`: extended `collectCandidateRefs(text, { includeSelected })` to append `@selected` behind sidekick building while preserving the 6-reference card limit, and added `projectSelectedSummary` / `projectCardRefs` to explicitly copy only own finite positive numeric `selected.bounds.{sizeS,sizeU,heightM}` and safe positive integer `selected.partCount` for the `@selected` literal only (ignoring hostile extra fields, getters, inherited props, and `selected` attached to non-`@selected` refs) while omitting missing or invalid summaries. No build edit capabilities were added.
- `apps/web/src/sidekick/boot.ts`: gated `@selected` requests and projection via `flagsOn(app.flags, options.registeredFlags ?? allFlags())` so a bare unregistered URL token cannot enable a hidden feature before `#7205`/`#7249` registers `sidekick-build`, while automatically enabling once registered.
- `apps/web/src/sidekick/context/index.ts`: allowed `@selected` in `binding(...)` and validated its numeric `selected.bounds.{sizeS,sizeU,heightM}` and `selected.partCount` via the strict allow-list `record(...)` validator, rejecting missing summaries on `@selected`, `selected` on any other ref, non-positive/non-finite bounds, non-integer counts, extra fields, and inherited/accessor properties while rendering fixed-vocabulary ASCII (`build WxDxH m, N parts`) within the 1200-character card budget.
- `apps/web/src/sidekick/context/card.test.ts` and `apps/web/src/sidekick/integration.test.ts`: added unit and end-to-end tests covering flag off/on (with registered flag injection), 6-ref slot limits, 1200-char card budget, hostile extra fields/getters/ids, missing/invalid summaries, and verification that no `build.*` edit capabilities are silently exposed.

## Verification

- Targeted tests: `src/sidekick/context/card.test.ts`, `src/sidekick/integration.test.ts`, `src/flag-hub/flag-registry-single-source.test.ts`
- Full workspace check: `CI=true pnpm check`
