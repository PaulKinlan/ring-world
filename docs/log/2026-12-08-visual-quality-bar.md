# 2026-12-08: the visual quality bar

Tool: Claude Code (Opus 5.5), thread "Raise the graphics to a stunning standard".

## What Paul asked
The concept sketches are too low fidelity. The graphics have to be incredible, in the
class of No Man's Sky, and he accepts the complexity. Later: encode the bar in AGENTS.md
and the implementation plan.

## What I did
- Asked two choices as cards; Paul chose the recommended option both times: the full
  look on gaming GPUs with the same art scaled on laptops (decision
  `2026-12-08-visual-quality-tiers`), and scanned detail with generated colour for
  surfaces (decision `2026-12-08-hybrid-surface-textures`). Recorded the requirement
  itself (`2026-12-08-visual-quality-bar`) and proposed a 12 ms hero GPU budget
  (`2026-12-08-hero-gpu-budget`).
- Wrote design sections 33 (visual target: ten pillars with checks, art direction,
  reference views) and 34 (M1.5 frame, targets, techniques, tiers, per-pass budgets).
  35 (water) was written by the water thread at the same time and is referenced, not
  changed.
- Built `demos/proof-of-look/`, a real-time WebGPU scene: baked terrain maps, polar
  terrain grid to 150 km, GPU-scattered trees and rocks with indirect draws, vertex-
  shader grass, height-field and cascaded shadows, flat-slab atmosphere, the arch and rim
  walls, volumetric clouds with shadows, water with screen-space reflections, bloom,
  auto exposure and a filmic tone map. Five reference-view presets, two quality tiers.
- Added 12 M1.5 task files (no changes to any existing task): `contract-render-hifi`,
  `assets-surface-library`, `render-taa`, `render-post`, `render-shadows`,
  `render-atmosphere-hifi`, `bench-reference-views`, `render-clouds`,
  `render-reflections`, `render-ambient`, `render-surface-materials`,
  `render-vegetation-look`. They follow the plant tasks' shape, including "Needs a real
  GPU". `pnpm check`'s task-file checks pass. The planning thread creates the issues
  after merge.
- AGENTS.md rule 11 (visual quality is a requirement) and plan section 19.
- Questions for Paul: `2026-12-08-look-physical-or-stylised` (V2) and
  `2026-12-08-box-art-view` (V1).

## What I learned
- Headless Chromium with SwiftShader runs WebGPU compute and render passes, but
  presenting a WebGPU canvas loses the device on the first frame. Rendering to a texture
  and reading it back works (`?offscreen`). Flags used: `--enable-unsafe-webgpu
  --enable-features=Vulkan --use-vulkan=swiftshader --use-webgpu-adapter=swiftshader
  --disable-vulkan-surface`, on an `http://localhost` page.
- Timestamp writes: a render pass with `timestampWrites` must name at least one index.
- Multiple scattering folded in at full strength made the sky light swamp the star at
  golden hour; it must be scaled as an isotropic term (1/4π), as in Hillaire.
- Water rebuilt from a half-precision distance buffer sparkles; rebuild it from the plane.
- Software-rendered frame times (hundreds of ms per pass at 430 × 240) are meaningless
  for performance; they only show the passes run.

## Stills
Made with `demos/proof-of-look/capture.cjs` (Playwright), serving the demo folder on localhost:
`node capture.cjs "http://localhost:8123/index.html?still=4&w=640&h=360&q=laptop&offscreen&clean&preset=<view>" out.png`

## Left unfinished
- Real-GPU frame times of the demo at both tiers (needs Paul's computer).
- Hero-tier stills at full resolution (software rendering takes too long here).
- TAA, baked cloud noise, the surface library and impostors are task work, not demo work.

## Review fixes (PR 119)

- Pass order changed after review: a depth, normal and motion prepass at 150 and ambient
  occlusion at 160, so the lit passes read this frame's occlusion; the scene copy at 270
  and reflections at 275, so water at 280 reads this frame's reflections. Budgets moved
  0.4 ms from terrain and plants to the prepass; totals unchanged.
- New task `render-hifi-integration` (wave 5) owns the renderer side: target allocation,
  prepass, scene copy, jitter and resolution hooks, the hand-over to post, and stub hooks
  the lit passes call. Feature tasks fill the stubs and no longer edit other passes.
- Demo: distance target now in km (half precision overflowed past 65 km), maps are
  regenerated after the frame uniforms are written, grass toggles reset accumulation,
  SSR hits get the air between water and the reflected point.
