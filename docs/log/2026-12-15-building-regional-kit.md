# Regional building kit (#6491)

[fleet implementer] Extracted the #6506 layout into `src/building/architecture/site.ts`. Render-only local coordinates; no edits, owners, preview modes, new IDs, dependencies, or ABI changes. Notified #6463. The workbench surveys and rotates once. No production placement or collision.

- Shared stepped courses, braced threshold, bearing piers, slate fall and seeded flue joints. Water house: gable and channel. Relay: paired trussed legs around a wind slot. Court: side arcades around two open collecting wells split by a dry causeway. Abandonment loses roof, truss or arcade spans; repairs add a rafter, counterbraces or knee braces. Floor and entrance do not move. Ground is sampled, not excavated; use a surveyed, gently graded site, not a cliff.
- `pnpm --filter @arcward/render exec vitest run --project node src/building/architecture`: 10 tests passed. Mesh projection, positive winding determinant, outward pitch, scale limits, entrance and ground-connected envelopes for all 27 family/state/grade combinations (seed 42, repeat and contrast 43; flat and ±0.22 × (y − x)). Envelope contact is a conservative regression check, not a physics solver. Mixed 2049 inputs packed to 2048 at 64 B, five occupied kinds. After #6466 landed, added a local-only pack assertion: zero regional instances.
- `node --test packages/render/workbench/hamlet.test.ts`: five passed including URL fallback, marks and intervening ridge clearance. Also deep-compared no-family output against the original #6506 fixture on all three test grades: identical items in order, steps, floor and cameras. Render typecheck passed.
- `pnpm --filter @arcward/web exec vite --port 56491`, `/wb/render/building.html?preset=hamlet&camera=approach&family=water-house&state=intact&seed=42&quality=low&t=0.73&play=0`. Omit family for the original. Swap `ridge-relay` or `flood-court`, `abandoned` or `repaired`. Approach is 20 m, `camera=doorway` 2 m, `camera=roof&range=200` a raised telephoto silhouette 200 m back in plan (without range: original overhead mark).
- [Worker preview c50cc10](https://bc856764-arcward.kinlan-test.workers.dev/wb/render/building.html?preset=hamlet&family=water-house&camera=approach&play=0): root 200, workbench 404 with and without family (#6510). Deployment cannot exercise this workbench; use local Vite. Hardware adapter, comparative GPU frame cost and full-resolution captures remain `needs-gpu-check`.

## [Composition sheet](https://github.com/PaulKinlan/ring-world/pull/6518#issuecomment-7731292888)

Local Vite (#6510): approach and threshold at c10ab9f75, final far camera as committed in 9fade244a. Playwright Chromium 159.0.8154.6, Google SwiftShader Vulkan, 960×540, building workbench, Low, frozen dusk as above, Motion button set to reduced. Wait for five draws, hide HUD, greyscale thumbnails with ImageMagick. For software capture only, paced animation callbacks on queue completion (unpaced captures were blank). The original 200 m camera hid the court and house behind a rise. Re-shot all three after surveying sightlines; the gable, tall open slot and wide split roof now read without colour. Narrow masonry seams still visible (#6514). No workbench errors on the final views.

| Intact, seed 42 | visible | indexed triangles | building draws | approach HUD frame p50 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Original fixture | 43 | 1896 | 5 | 1.82 |
| Water house | 45 | 1992 | 5 | 2.66 |
| Ridge relay | 33 | 1452 | 5 | 1.44 |
| Flood court | 46 | 2028 | 5 | 2.69 |

Triangle count: sum `buildAllBuildingMeshes()` range `indexCount / 3` per kind across the fixture items (same counts as flat ground). Instance/draw counts were stable at all three marks. HUD readings are startup samples from a paced software run, **not** GPU timings or performance evidence. Repeat the same poses at Low/High on hardware for the outstanding comparison. Run `pnpm install --frozen-lockfile` and `pnpm check` after main integration; head receipt on #6518.
