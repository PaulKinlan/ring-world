# Native anatomy — fleet render, #6493

## Shape and budgets

Kezir Lofin initially failed the new LOD2 neck test at x ≈ 0.23 body lengths. A separate head shell survived the cut but the neck did not. Keep a low-sided neck and retain the walking pairs instead of spending those triangles on radial samples. Sink roots into the actual waist and chest; distribute dorsal mounts through the waist. A sloping terminal ring can leave one foot hovering when only the lowest point of the whole animal is grounded, so seat each leg as a unit before normalization.

Grazers get a deep brisket, tucked waist, pinnae, a dropped snouted muzzle, joint taper and paired toe lobes. Only horn-pair grazers use leaf blades. Burrowers carry a broad, low shoulder and a wide, upturned first pair of digging pads. Gliders fold at half span; sail spars use the same controls as the leading edge. Plume tails flare from the shaft instead of using separate floating plates. The mesh remains normalized from LOD0 and the shader, 12-float layout, species dimensions, hitboxes and atlas keys are unchanged. No new switch: the existing modular path is on by default, `?flags=no-modular-fauna` selects legacy geometry.

## Reproduction and measurements

- From `packages/render`: `pnpm vitest run --project node src/fauna` (40 passed); `pnpm exec tsc --noEmit`. The assembly suite checks outward winding, unit normals, UV/attribute bounds, repeated bytes, contact, neck coverage and LOD counts. The 50-species matrix ranged 2030–2214 / 380–504 / 144–190. Three-LOD timing test: 0.859 ms best (0.533 normalized), target 1.2 ms.
- Additional Node 26 sweep: assemble `createSampleMorphologyGenome` for s = 0…1499 cycling grazer/burrower/glider/construct/shoaler, seed s, gravity 0.3 + (s % 17)/7, strangeness (s % 19)/18, nocturnal on even seeds, plus both full catalogs below. Range 1996–2246 / 368–528 / 144–190. Separately generated small class-atmosphere rings `sculpt-0` through `sculpt-59` via the workbench generator's Vite imports, all 987 species within range (maxima 2392/524/186).
- [Silhouettes and shaded turntable strips](https://github.com/PaulKinlan/ring-world/pull/6513#issuecomment-7728979495) and [replay for full-resolution PNG and MP4](https://github.com/PaulKinlan/ring-world/pull/6513#issuecomment-7729020772). Orthographic side/top, fixed gait, all LODs, before/after. Software diagnostic light only. For the table use the replay's `g` entries: warm `assembleModularFaunaMesh` 50 times per genome, measure 11 batches of 20 calls with Node `performance.now()`, divide by 20. Raw ms on a shared Linux VM.

| Small ring / species | Genome | Triangles 0/1/2 | Best / median ms |
| --- | ---: | --- | --- |
| amber-hollow 0 | 1230359982 | 2068/480/176 | 0.707 / 0.923 |
| delvor-furraszen 0 | 1529003594 | 2098/472/180 | 0.663 / 0.746 |
| amber-hollow 1 | 3181813310 | 2082/468/174 | 0.726 / 0.941 |
| delvor-furraszen 1 | 1705383740 | 2114/432/174 | 0.658 / 0.712 |
| amber-hollow 2 | 106400382 | 2030/376/178 | 0.747 / 1.045 |
| delvor-furraszen 14 | 2225594517 | 2108/436/178 | 0.863 / 1.170 |

## Integration and limits

Serve `pnpm wb render` and open `/wb/render/fauna.html?ring=amber-hollow&species=0&angle=side&gait=0&play=0&spin=0&lod=0&mesh=auto`; compare `mesh=disabled`, `lod=1/2` and `ring=delvor-furraszen`. Only the grazer selections are baked into the workbench. Compare the [deployed build](https://85747c97-arcward.kinlan-test.workers.dev/?flags=fauna,modular-fauna) with `?flags=fauna,no-modular-fauna`. Chromium 159.0.8154.6 software WebGPU, 800×500 Low, 90° side camera at 2.9 m: Kezir compiled once, one active slot (187680 bytes); disabled mode reported Legacy, zero compiles/slots/bytes. Both preview URLs loaded, with fauna species messages on the render port (catalog transmission is independent of the atlas switch). Ordinary headless screenshots captured the HUD but not canvas pixels; use the diagnostic replay above for composition. `pnpm check` on cb040c132 passed in 1241 s, including 604 render browser tests (2 skipped by suite). Final after-main `pnpm install --frozen-lockfile` / `pnpm check` receipt and further preview observations on #6513.

`needs-gpu-check`: no physical adapter here. Repeat on hero/laptop with `pnpm bench --gpu-check`, record browser, GPU, resolution, quality and timings against legacy, and inspect animated sockets, gloss/UV stretching, wing and crest seams and transition distances in motion. Diagnostic views show the joined neck and maintained stance, not proof of zero popping: far legs lose bends on many-pair bodies, secondary vanes and fine ornaments simplify, and scoops and toes reduce to the pad outline.
