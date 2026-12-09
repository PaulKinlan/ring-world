# M2: Instanced 3D Models (`?flags=models`)

**The question:** Do procedural ruins, stations, and personal craft models integrate into the
ringworld landscape cleanly behind `?flags=models` while holding `gpu.models <= 0.8 ms` and
`modelSitesMs <= 1.0 ms` (with zero impact when the flag is off)?

**How to run it:** Open any link below in current Chrome (`pnpm dev` locally, or the deployed
Cloudflare preview/production URL). Every link starts 28 m from a deterministic worldgen ruin
cluster facing straight at it. Add `,craft` to `?flags=models,craft` to ride the Personal Ship
(and Flycycle once `craft/flycycle` publishes in `#1115` PR 2/2) using the 3D craft models.

**The answer:** **Yes — holds every budget with wide headroom.**
- **`modelSitesMs` (`<= 1.0 ms`/tile budget):** `0.0033 ms/tile` normalised (`0.0034 ms/tile` raw
  best across level-2 tiles via `@arcward/perfkit` `measureBudget`, ~300× under budget).
- **`gpu.models` (`<= 0.8 ms` budget at 1080p laptop tier):** `0.084–0.089 ms` p50 measured on Apple
  Metal 3 in `packages/render/src/models/pass.browser.test.ts` (4096 instances prepare median
  `0.245 ms`, 9/9 WebGPU tests passing with `0` validation errors).
- **Flag off (`/` without `models`):** `apps/web/src/flags/models.ts` stays 100% lazy behind a
  dynamic `import('../models/boot.ts')` — zero extra bundle bytes, zero `/assets/models/` fetches,
  zero `MessagePort` handoff, zero `modelSitesMs` samples, and zero GPU pass work.

## Three rings starting next to a ruin (`?flags=models`)

| Ring | Class | Ruins (`?flags=models`) | Ruins + Craft (`?flags=models,craft`) | Verified nearby ruins |
| --- | --- | --- | --- | --- |
| `amber-hollow` | Tuned | [ruins](https://arcward.app/r/amber-hollow/ba-bil/-519.436,-2.33?t=0.4&look=0,-4&class=tuned&flags=models) | [ruins + craft](https://arcward.app/r/amber-hollow/ba-bil/-519.436,-2.33?t=0.4&look=0,-4&class=tuned&flags=models,craft) | 1+ ruin, morning light (`t=0.4`) |
| `kulnon-berosrus` | Small | [ruins](https://arcward.app/r/kulnon-berosrus/ba-bil/-127.501,11.763?t=0.42&look=0,-4&class=small&flags=models) | [ruins + craft](https://arcward.app/r/kulnon-berosrus/ba-bil/-127.501,11.763?t=0.42&look=0,-4&class=small&flags=models,craft) | 3+ ruins in cluster (`t=0.42`) |
| `velvet-ridge` | Great | [ruins](https://arcward.app/r/velvet-ridge/ba-bil/-4980.036,-5.529?t=0.38&look=0,-4&class=great&flags=models) | [ruins + craft](https://arcward.app/r/velvet-ridge/ba-bil/-4980.036,-5.529?t=0.38&look=0,-4&class=great&flags=models,craft) | 3+ ruins on great ring (`deltaPosS` wrap exact) |

## Craft placeholder handoff note (`render-craft`)

When both `?flags=models` and `?flags=craft` are active, `apps/web/src/models/boot.ts` subscribes to
both `app.sim.on('craft', ...)` and `subscribeCraftTelemetry` (`apps/web/src/craft/bridge.ts`) and
appends the mounted craft (`craft/personal-ship`, plus `craft/flycycle` as soon as `#1115` PR 2/2
publishes it) via `appendCraftModelInstance`. A tiny follow-up PR in `packages/render/src/craft/`
(kept separate so `models-integration` stays strictly inside `apps/web/` and avoids colliding with
active `packages/render/src/craft/` work) will suppress `CraftPass`'s procedural placeholder hull
when `models` is in `ctx.flags` and the craft tier is loaded in `ModelPass`.

## Perf HUD metrics to check

- `modelSitesMs` (`<= 1.0 ms` per tile): emitted by `ModelSiteTileCache` on tile miss.
- `gpu.models` (`<= 0.8 ms` at 1080p laptop tier): emitted by `ModelPass`.
- Flag off (`/` without `models`): `models` modules stay un-imported (`0` extra bundle bytes,
  `0` `modelSitesMs` samples, `0` GPU cost).
