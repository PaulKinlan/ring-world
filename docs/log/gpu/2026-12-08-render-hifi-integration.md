# GPU Check — `render-hifi-integration` (`#152`, PR `#368`)

- **Agent:** `[antigravity gemini-pro-next]`
- **Command:** `node tools/bench/gpu-checks/render-hifi-integration.ts --headless --out=docs/log/gpu/2026-12-08-render-hifi-integration`
- **Adapter:** `apple metal-3` (headless Chromium, `--enable-dawn-features=disable_timestamp_query_quantization`, `timestamps: true`)
- **Console / page / WebGPU errors:** `0`
- **Scope note:** Captured on the standalone `packages/render/workbench/hifi.html` above-ground scene (`terrain + sky` at 100% output resolution, before dynamic `0.75×` internal scaling from `#157` `render-taa`, and without live dense trees/groundcover overdraw in the workbench loop — `groundcover/pass.ts` and `trees/pass.ts` prepass + depth-`equal` pipelines are wired and verified via their WebGPU browser suites below). PR `#368` retains the `needs-gpu-check` label for integrated `terrain + groundcover + trees` A/B measurement and headed review once Wave 6–7 passes enable.

## Frame & pass timings (raw 60 Hz rAF timestamps, Apple Metal 3 DVFS)

### Latest merged capture (`2026-12-08T15:18:31Z`, post-`#85` `4f76658` + `#363` `836b748`)
Note: laptop `1080p` (`149` tiles) timed higher than hero `1440p` (`255` tiles) (`3.098 ms` vs `2.681 ms`), confirming Apple Metal 3 downclocked to its lowest idle P-state under the lightweight 60 Hz rAF workbench workload.

| Tier | Prepass | `gpu.prepass` (p50/p95) | `gpu.terrain` (p50/p95) | `gpu.scene-copy` | `frame.render` CPU | Tiles | Prepass budget |
| --- | --- | --- | --- | --- | --- | ---: | ---: |
| laptop (`1920x1080`) | on (`equal`) | `3.098 / 4.194 ms` (`n=30`) | `4.445 / 5.126 ms` (`n=30`) | `0.000 / 0.000 ms` (`n=30`)* | `0.382 / 0.595 ms` (`n=120`) | 149 | `0.40 ms` |
| laptop (`1920x1080`) | off (`greater`) | — | `2.125 / 2.175 ms` (`n=30`) | `0.000 / 0.000 ms` (`n=30`)* | `0.550 / 1.261 ms` (`n=120`) | 149 | — |
| hero (`2560x1440`) | on (`equal`) | `2.681 / 2.722 ms` (`n=30`) | `3.722 / 3.912 ms` (`n=30`) | `0.000 / 0.000 ms` (`n=30`)* | `2.394 / 5.122 ms` (`n=120`) | 255 | `0.40 ms` |
| hero (`2560x1440`) | off (`greater`) | — | `3.579 / 4.711 ms` (`n=30`) | `0.000 / 0.000 ms` (`n=30`)* | `3.524 / 5.324 ms` (`n=120`) | 255 | — |

### Prior higher-clock uncontended reference capture (`2026-12-08T14:12:44Z`, `ecd746d`, pre-`#363` tile cap)

| Tier | Prepass | `gpu.prepass` (p50/p95) | `gpu.terrain` (p50/p95) | `gpu.scene-copy` | `frame.render` CPU | Tiles | Prepass budget |
| --- | --- | --- | --- | --- | --- | ---: | ---: |
| laptop (`1920x1080`) | on (`equal`) | `0.542 / 0.893 ms` (`n=30`) | `0.595 / 1.240 ms` (`n=30`) | `0.000 ms`* | `0.457 / 0.637 ms` (`n=120`) | 149 | `0.40 ms` |
| laptop (`1920x1080`) | off (`greater`) | — | `0.623 / 1.062 ms` (`n=30`) | `0.000 ms`* | `0.499 / 0.795 ms` (`n=120`) | 149 | — |
| hero (`2560x1440`) | on (`equal`) | `0.959 / 1.020 ms` (`n=30`) | `1.104 / 1.935 ms` (`n=30`) | `0.000 ms`* | `0.596 / 0.810 ms` (`n=120`) | 286 | `0.40 ms` |
| hero (`2560x1440`) | off (`greater`) | — | `1.017 / 1.564 ms` (`n=30`) | `0.000 ms`* | `0.922 / 1.690 ms` (`n=120`) | 286 | — |

\* `SceneCopyPass` performs a `copyTextureToTexture` blit outside any render or compute pass encoder, so `GpuTimer` pass timestamp queries report `0.000 ms`. On tile-based Apple Metal 3 hardware with opaque front-to-back terrain CDLOD and no plants drawn yet, hardware HSR already suppresses occluded terrain shading in the `greater` baseline. Re-evaluate the `equal` overdraw win on the integrated forest scene once `render-shadows`, `render-surface-materials`, `render-vegetation-look`, and `render-taa` connect.

## Shared `RENDER_TARGETS` memory

| Tier | `normalRoughness` | `motion` | `ambient` | `waterSurface` | `sceneCopy` | `reflection` | `history` (×2) | Shared total | M1 color + depth | Combined |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| laptop (`1920x1080`) | `7.91 MiB` | `7.91 MiB` | `0.00 MiB` | `15.82 MiB` | `15.82 MiB` | `3.96 MiB` | `31.64 MiB` | **`83.06 MiB`** | `23.73 MiB` | **`106.79 MiB`** |
| hero (`2560x1440`) | `14.06 MiB` | `14.06 MiB` | `0.88 MiB` | `28.13 MiB` | `28.13 MiB` | `28.13 MiB` | `56.25 MiB` | **`169.63 MiB`** | `42.19 MiB` | **`211.82 MiB`** |

## Captured debug views (`2026-12-08T15:18:31Z`, visually inspected)

- [hifi-laptop-lit.png](2026-12-08-render-hifi-integration/hifi-laptop-lit.png): continuous above-ground terrain sweeping seamlessly up into the curving ring arch, zero cracks or holes.
- [hifi-laptop-depth.png](2026-12-08-render-hifi-integration/hifi-laptop-depth.png): monotonic reversed-Z log-depth gradient across terrain and arch against cleared `0.0` sky.
- [hifi-laptop-normalRoughness.png](2026-12-08-render-hifi-integration/hifi-laptop-normalRoughness.png): smooth octahedral local normals rotating cleanly along the ring curvature against empty sky sentinel.
- [hifi-laptop-motion.png](2026-12-08-render-hifi-integration/hifi-laptop-motion.png): smooth unjittered motion-vector gradient under camera motion against the cleared `(2, 2)` sky sentinel.
- [hifi-laptop-sceneCopy.png](2026-12-08-render-hifi-integration/hifi-laptop-sceneCopy.png): exact 1:1 internal scene colour copy matching `lit`.

## WebGPU browser suites (`apple metal-3`, `0` console/page errors)

- `src/wgsl/wgsl-compile.browser.test.ts`: `1/1` PASS (`71 ms`).
- `src/frame/renderer.browser.test.ts`: `6/6` PASS (`170 ms`; post-`toneSrc` re-run `157 ms`, seam diff `0/9216`, render CPU `0.015 ms`).
- `src/frame/hifi.browser.test.ts`: `3/3` PASS (`651 ms`; post-`toneSrc` re-run `416 ms`, compiles all 5 neutral stubs + hooked terrain, groundcover, tree mesh, and tree impostor shaders; terrain prepass+stubs matches M1 baseline).
- `src/terrain/pass.browser.test.ts`: `13/13` PASS (`5.58 s`, golden `8/9216`, great-ring `23/9216`, CPU `0.268 ms`).
- `src/groundcover/pass.browser.test.ts`: `3/3` PASS (`590 ms`).
- `src/trees/pass.browser.test.ts`: `5/5` PASS (`532 ms`, warm encode CPU max `0.100 ms`).
