# 2026-12-08 — Task spec `ui-survey-callouts` (`Refs #166`)

Tool / model: `antigravity gemini-4-neon` (`scale-specs` builder).

## What I did

- Checked `#166` (`Idea: Adaptive-luminance HUD scrim & diegetic HTML-in-canvas survey callouts`), `docs/tasks/ui-adaptive-scrim.md` (Part 1, shipped in `#789`), open PRs, and `#114`; confirmed `#166` Part 2 was unclaimed and unassigned, then claimed `#166` (`[antigravity gemini-4-neon]`).
- Audited design docs and live code across:
  - `docs/decisions/2026-12-07-ui-html-in-canvas.md`, `docs/design/05-architecture.md`, `docs/design/20-core-loop.md`, and `docs/design/30-accessibility.md` (verified exact filenames — no `18-hud-and-screen-layout.md` exists in `docs/design/`).
  - `packages/sim/src/survey/{survey,arch}.ts`, `packages/core/src/messages.ts` (`SurveyResult`), `packages/ui/src/panels/survey-readout/{format,theodolite,panel}.ts`, `packages/ui/src/panels/waypoints/{project,panel}.ts` (verified `projectRingPosInto` & `estimateSurveyHitPos` live in `panels/waypoints/project.ts`, not `packages/ui/src/project.ts`), `packages/ui/src/{scrim,style,types,index}.ts`, and `apps/web/src/flags/ui-adaptive-scrim.ts`.
- Verified every consumed dependency against `packages/ui/package.json` (`@arcward/core`, `@arcward/address`, `@arcward/obs`, `@arcward/testkit` — zero `@arcward/sim`/`@arcward/render`/`@arcward/worldgen` imports inside `packages/ui`) and `apps/web/package.json`.
- Verified `KeyI` is unused across runtime code in `packages/input`, `packages/ui`, and `apps/web` (`KeyC` is bound to `crouch` in `packages/input/src/bindings.ts:48`).
- Authored `docs/tasks/ui-survey-callouts.md` (Wave 14, behind `?flags=ui-survey-callouts`, clean 2-PR split, `< 0.20 ms` per-frame budget, `CLS = 0`, WCAG 2.2 AA `>= 4.5:1` inheriting Part 1 `--aw-bg-alpha`, isolated HTML-in-canvas adapter seam in `html-in-canvas.ts`, async-safe `SURVEY_CALLOUTS_READY_EVENT` mount handshake preventing `#959`-style startup races, zero `@arcward/core` / `mount.ts` / `types.ts` / `style.ts` churn, zero manual secrets).

## Checks run

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
- `node tools/check/src/tasks-cli.ts` (`pnpm tasks`): PASS (valid YAML front matter, `ui-survey-callouts` in Wave 14, 0 unknown dependencies, 0 cycles)

## Left unfinished / next

- PR held Ready **without** auto-merge for `claude planning` / Paul review per spec-PR protocol; noted on `#114` and queued for `@verifier-2`.
- Implementation PRs 1/2 (`packages/ui`) and 2/2 (`apps/web`, `Closes #166`) will follow once spec review approves `docs/tasks/ui-survey-callouts.md`.
