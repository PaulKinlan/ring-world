# Water house at the primary fault (#6498)

Fleet render. Staged on #6575 (`5d72d63dd`, regional kit integrated) for its compact
condenser. No placement or mesh changes to the existing procedural landmarks.

## Replay and ownership

Open `/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2&flags=hero-landmarks,ring-repairs`.
This is the **900 m** walk start; follow the same bearing to the door. Compare
`flags=hero-landmarks,no-ring-repairs`. Use the solo Faults control to complete
`ls-8` in range and reload the same save. There is no independent render cheat.

- The web controller (`apps/web/src/ring-repairs/boot.ts`, #6639) selects the
  surveyed fault on the two approved small v2 save keys, sends its initial
  completion bit and subsequent changes, and sends null when leaving. The worker
  bridge owns flags, key, position, condition, solo-only validation and replay
  when the grounded pass is replaced. No reads of the mixed artificial-light
  mask, building batches, player ownership, simulation water or storage in render.
- Only a non-null snapshot imports the local module. Clear, ring change and
  destroy invalidate pending imports and release site buffers. No site allocation
  on GPU until the pad is in range with both centre and tower ground resident.
  The resident centre translates the rigid kit as terrain detail changes; the
  local grade is fixed from #6497, not frozen from a coarse first sample.
- The half-turn puts the open door on +s and the collecting race on +u. The
  shoulder at (-8,+7) preserves the central path. Rechecked the shifted 12 m
  crown offline via Vite SSR `ringContext` and `heightAt`, small v2 class
  atmosphere. At each integer metre along the approach, compare terrain at
  `(d-x, 7*x/(d+8))` relative to the pad to the line from the +1.7 m eye at
  `(d,0)` to the crown. Minimum clearances for d = 1000/900/220/200/50 m:
  1.72/1.39/1.81/1.90/1.91 m. At +3.64 u the bed falls from 681.15 to
  680.59 m across 8 m. The gate lifts 0.63 m. The opaque reflective film uses
  the existing landmark specular/sky response, not a second water reflection.

## Measurements

`pnpm --filter @arcward/render exec vitest run --project node src/hero-landmarks src/frame/pass-targets.test.ts`:
23 passed. The initial red test observed zero site prepass draws. Now two draws
for colour (compound, race) plus two when depth prepass runs; no additional
render pass. At >1600 m, unloaded, cleared or disabled: zero site draws. Fade
uses the normal dither phase. No procedural atlas slots consumed.

| State | Triangles | Vertex bytes | Index bytes | Instance bytes | Total GPU buffer bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Blocked | 3620 | 198976 | 43440 | 128 | 242544 |
| Repaired | 3728 | 205888 | 44736 | 128 | 250752 |

Measured typed-array byte lengths on Chromium; one state resident. Excludes
allocator overhead and temporary CPU mesh build arrays. Static indexed geometry
uploaded once per resident snapshot, 128 B CPU instance scratch uploaded once
per visible frame, no additional textures or pipeline compilation.

`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/hero-landmarks/pass.browser.test.ts -t 'surveyed fork'`:
Low, 768×432, landmark-only reversed-depth backdrop, fixed light, SwiftShader.
Ridge (1000 m), channel (200 m oblique) and doorway (6.5 m from centre) changed
82/925/4202 pixels through repair respectively; zero changed on repaired replay.
The isolated cameras establish composition, not live terrain occlusion or speed.
Also inspected `/wb/render/ridge.html?size=pad&site=bench&quality=low&light=0.36`
via the web Vite server, Chromium 159.0.8154.6.

Captured the same isolated pass with `captureFrame` on a 101-frame eye rail:
start at +1000 m, subtract 9.94 m/frame through +6 m, eye `heightAt + 1.7`,
yaw π, FOV `min(1.08, 0.06 + 18/distance)` and look at the pad centre +
`min(6, 1.8 + 0.025*distance)` m. Two colour draws throughout. Local temporary
artifacts outside Git (#5306): `/tmp/6498-walk.mp4`, `/tmp/6498contact.jpg`
(both states and an extra inspection down the channel). No public media host.

Cloudflare preview `5b51fc45-arcward.kinlan-test.workers.dev` (`f9ff1692b`),
Playwright Chromium/SwiftShader 768×432, URLs above: both HTTP 200, the opt-in
route posted one blocked snapshot through Worker/MessagePort; with repairs off,
none. The same route at `21.855,-29.768` opened the 0/15 solo work prompt and
requested the lazy water-house chunk on opt-in. The early software screenshot
was still streaming. Rechecked arrival on `ea881d49-arcward.kinlan-test.workers.dev`
(`8d538b39b`, `&q=low`), allowing 97 s for software rendering before capture.
The intact house, dry bed, open doorway and tower stood in the forest where the
control showed bare terrain. Used the four site work buttons in order: 4, 8,
12, complete. Observed exactly `[false, true]` in site snapshots. The completion
camera looked up toward the arch, so the close film comparison is from the
isolated test, not that final live frame. Local `/tmp/6498-live-true.png` and
`/tmp/6498-live-after.png` outside Git. The production build reports 8.71 kB
for the lazy chunk; the off control requested none.

`pnpm install --frozen-lockfile` then `pnpm check` passed on `fbcb1624c` in
927 s, including the full render browser suite (187 files passed, one skipped).
See #6700 for the check receipt after subsequent main integration.

No physical adapter here (`/dev/dri` absent). **needs-gpu-check**: hardware
p95 delta on/off via `pnpm bench --gpu-check`, High/Low reference comparisons,
full-resolution traversal and actual device-loss recovery remain pending.
