# 2026-12-14: A shared closed-cylinder link gets the generator and light its strips need (#5944)

- **Tool / model:** Claude Code (Opus 5.5), project thread "Finish O'Neill cylinder worlds"
- **Branch:** `claude/project-thread-3wmxei`
- **Task:** `ringspec-capped-link-defaults` (#5944). Split out of PR 5946 at review; background in
  `docs/log/2026-12-13-oneill-cylinders-finish.md`.

## What changed

- `packages/ringspec/src/cylinder.ts`: `cylinderGeneratorFor`, `cylinderDayClock`,
  `cylinderSourcesFor`, `cylinderLightSourcesFor`.
- `ringSpecFromSeed`, for `ends: 'caps'` only: generator from the strips unless overridden, the
  class's built light unless a scheme is named, `lightSources` from the strips. A capped spec
  always writes `generator`, even `ring-v1`.
- `apps/web/src/app.ts`: `?gen=ring-v1` is dropped as redundant only on open rings.
- Render's sky keeps its own copy of the source rule; `oneill.test.ts` holds it equal to ringspec's.
- `vite.config.ts`: `ringspec/src/cylinder.ts` joins the boot group with `generate.ts`.
- Worldgen experience golden for the capped Option B case: digest only (count and kinds unchanged),
  because the capped spec now takes the built light.

- `@arcward/address` (the `generator=` parameter from #5971): `generator=ring-v1` is parsed and
  formatted on capped links, dropped as redundant only on open rings.
- Golden links (`packages/address/src/golden/links-1-dev.json`, `pnpm gen-release snapshot`):
  49 of 270 samples change, all closed cylinders, and only their `ringKey` (the spec now carries
  `lightSources`, and the two bare `ends=caps` cases also take the cylinder generator). Every
  place, sector and link string is unchanged. Allowed before launch (decision
  `2026-12-13-launch-keeps-todays-worlds`; the fixture is a snapshot until release 1).

## Review point fixed (PR 5946, Codex)

Before: an explicit `?gen=ring-v1` capped link lost `gen=` when the page rewrote the URL, and the
spec omitted the default generator, so a reload would have reopened it as an O'Neill cylinder. Now
covered by tests: ringspec generate -> corrected -> regenerate (same spec and `ringKey`, structured
clone keeps `generator`) for explicit and implicit capped links, and the app's open -> URL -> reopen.
Open rings: no `lightSources`, same fingerprints and goldens.

## Verification

See the pull request's `pnpm check` comment.
