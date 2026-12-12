# 44. Screens in the world (idea W4)

Status: **proposed design; the surface (#4897) and the render pass (#4898) are built behind the flag.** Idea W4 of
`docs/reviews/2026-12-11-gap-audit-and-ideas.md`. Paul asked for every idea to be planned
and scheduled (`docs/decisions/2026-12-11-all-ideas-planned-and-scheduled.md`). Written by
Claude Code (Fable 5.2) on 2026-12-11. When it is built is in
`docs/plan/2026-12-11-ideas-schedule.md`.

## What the player gets

Raise a hand-held atlas and it is a real object in the world showing the real atlas. A transit station has a departures board you can walk up to and read. A craft has a cockpit panel. Each is ordinary HTML, so it can be read by a screen reader, selected, translated and styled like the rest of the interface, and it is lit and angled like any other surface.

## How it works

- The platform piece is HTML-in-canvas: elements that are children of the canvas are laid out by the browser but drawn by the page into a texture. It is in an origin trial that runs through Chrome 154 and had breaking changes in 150 and 155, so the API names are not written here; the first task reads the current explainer and the one place the repo already uses it (`packages/ui/src/panels/survey-callouts`, flag off).
- One small host module owns the feature: it takes an HTML element, keeps it as a canvas child, and produces a texture that updates when the element repaints. Everything else talks to that module, so an API change touches one folder.
- The renderer is in a worker. The first task finds the supported way to get the element's picture to the worker's GPU device (the trial has a worker path), and measures it. If there is none that fits the frame budget, screens are composited by a small main-thread step and this design is revisited before more is built.
- A render pass draws each screen as a lit quad: emissive, with a little glass reflection, depth tested, and dimmed by distance so far screens cost nothing.
- Pointing works by casting the survey ray onto the quad, turning the hit into a position on the element, and sending ordinary pointer events. Keyboard focus moves into the element when the player "uses" the screen.
- Where the feature is missing, the same HTML opens as a normal panel over the view. Nothing is ever drawn as baked text.
- First three screens, in order: the hand-held atlas (useful everywhere), the transit board (at stations, with the transit flag), the craft cockpit panel.

### The render pass as built (`render-world-screens`, #4898)

`packages/render/src/world-screens` (`WorldScreensPass`, order `PASS_ORDER.groundcover + 14`):

- `setScreens([{ id, pose: { pos, yawRad, pitchRad? }, sizeM: [w, h], texture, version? }])`. `texture` is a plain `GPUTexture` (what `WorldScreenTextureSource.drawToTexture` fills), so `@arcward/render` needs no dependency on `@arcward/ui`. `yawRad` is the direction the picture faces, in the look-yaw convention.
- Screens are opaque scene geometry. With `render-hifi` they join the shared opaque prepass (depth, normal, motion), so fog, reflections, AO and TAA treat them like any other surface; the lit draw then tests against that depth without writing. Without the prepass, the lit draw writes depth itself.
- The picture is copied into a pass-owned `rgba8unorm-srgb` texture with a full mip chain, rebuilt only when `version` changes. Filtering happens in linear light and far screens average their text instead of shimmering. A texture that already has mips in an `-srgb` format is sampled directly.
- The picture is emissive at a fixed on-screen brightness (exposure is divided out, as signal fires do), with a thin dark bezel and a little glass: Schlick fresnel over a sky tint and a tight sun glint.
- The distance fade is in multiples of the screen's larger side. From 200× it dims toward a glow; past 400× (about 3 px at 1440p) it is not drawn at all. At most the eight nearest screens are drawn. With no screens there are zero GPU calls.
- `hitScreen(ray)` and the pure `hitWorldScreen(ring, ray, screens, maxDistanceM?)` cast the survey ray (`worldScreenRayFromView(pos, yaw, pitch)`) onto the front of each picture. They return `{ id, u, v, distanceM }`: `u` runs left to right, `v` top to bottom, matching element pixel coordinates.
- Measured on Metal 3 at 1440p: four screens add 0.018 ms to the GPU span. The log is `docs/log/2026-12-11-render-world-screens.md`.

## What it builds on (checked on `main` at `4ae639e`)

- `packages/ui/src/panels/survey-callouts`: the existing, switched-off use of HTML-in-canvas.
- `apps/web/src/ring-atlas`, `apps/web/src/transit`, `apps/web/src/craft`: the HTML that would be shown.
- Decision `2026-12-07-ui-html-in-canvas` (Paul's standing wish).

## Limits and risks

- The API is a trial. Production use needs an origin trial token for arcward.app, which Paul registers; without it the feature works only with a Chrome flag. It must stay behind our flag until the API ships.
- Each breaking change in Chrome can switch the feature off; the fallback panel means players lose nothing but the object in the world.
- Text on a tilted, distant quad is hard to read. Screens snap to a readable size and angle when used.
- Security: a screen must never show another player's free text inside an agent's view (design 40). Screens show generated and own data only until shared worlds have identity.

## Choices

Each has a default that stands unless Paul says otherwise.

| Id | Choice | Default |
| --- | --- | --- |
| WS1 | Which screen first | Hand-held atlas |
| WS2 | Register for the origin trial on arcward.app | Yes, when the first screen is ready to try |
| WS3 | Turn on by default | Only after the API ships in stable Chrome |

## Flag and tasks

Flag: `?flags=world-screens`. 5 tasks, one issue each.

| Task | Package | Size | Group | What |
| --- | --- | --- | --- | --- |
| `ui-world-screen-surface` | `packages/ui` | M | 2 | One host for HTML drawn into a texture, with a plain-panel fallback |
| `render-world-screens` | `packages/render` | M | 2 | Draw screens as lit, readable quads in the scene |
| `web-world-screen-atlas` | `apps/web` | M | 2 | The hand-held atlas as the first screen in the world |
| `web-world-screen-transit-board` | `apps/web` | S | 2 | A departures board at transit stations |
| `web-world-screen-cockpit` | `apps/web` | S | 2 | A cockpit panel in craft |

## When

Group 2, "with the Living Ring": starts when M3 is on by default (issue #4853). Tasks in an earlier group can start earlier, as the table shows.
