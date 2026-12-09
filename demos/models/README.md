# M2: Instanced 3D Models (`?flags=models`)

**The question:** Do procedural ruins, stations, and personal craft models integrate into the
ringworld landscape cleanly behind `?flags=models` while holding `gpu.models <= 0.8 ms` and
`modelSitesMs <= 1.0 ms` (with zero impact when the flag is off)?

**How to run it:** Open any link below in current Chrome (`pnpm dev` locally, or the deployed
Cloudflare preview/production URL). Add `,craft` to `?flags=models,craft` to ride the Flycycle
or Personal Ship using their published 3D models.

**The answer:** *Pending final preview-link inspection and Apple Metal 3 GPU check once
`render-model-reader` (#1100), `render-model-pass` (#1102), `render-model-weathering` (#1103),
`worldgen-model-sites` (#1110), and `assets-models-publish` (#1115) land on `main`.*

## Three rings to visit with `?flags=models`

| Ring | Preset | Ruins (`?flags=models`) | Ruins + Craft (`?flags=models,craft`) | Notes |
| --- | --- | --- | --- | --- |
| `amber-hollow` | Tuned | [ruins](https://arcward.app/r/amber-hollow?class=tuned&t=0.40&flags=models) | [ruins + craft](https://arcward.app/r/amber-hollow?class=tuned&t=0.40&flags=models,craft) | Morning light, mixed highland/coastal ruin belts |
| `kulnon-berosrus` | Small | [ruins](https://arcward.app/r/kulnon-berosrus?class=small&t=0.42&flags=models) | [ruins + craft](https://arcward.app/r/kulnon-berosrus?class=small&t=0.42&flags=models,craft) | Default small ring scale, coastal & ridge ruins |
| `velvet-ridge` | Great | [ruins](https://arcward.app/r/velvet-ridge?class=great&t=0.38&flags=models) | [ruins + craft](https://arcward.app/r/velvet-ridge?class=great&t=0.38&flags=models,craft) | Great-ring scale (verifies exact `deltaPosS` placement) |

## Perf HUD metrics to check

- `modelSitesMs` (`<= 1.0 ms` per tile): emitted by `ModelSiteTileCache` on tile miss.
- `gpu.models` (`<= 0.8 ms` at 1080p laptop tier): emitted by `ModelPass`.
- Flag off (`/` without `models`): `models` modules stay un-imported (`0` extra bundle bytes,
  `0` `modelSitesMs` samples, `0` GPU cost).
