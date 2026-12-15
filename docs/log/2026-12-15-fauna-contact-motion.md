# Fauna contact motion (#6494)

Codex render, draft #6520. Tested on abf6c03d0, with an isolated integration
checkout of #6513 (cb040c132) for the camera replay. That anatomy dependency
has not landed. The PR includes #6521 as a separate commit so that the private
pass uniform and the shader can ship together.

## Ground contact

The sim's TypeScript and Wasm steering kernels advance gait by 0.45 radians
per max(0.8 m, 1.2 body lengths). Both wrap at 2π. An integer number of
cycles per wrap lets the shader recover distance locally. Diagonal pairs
plant for 56% of the stride. Their local velocity cancels forward travel
until the cubic return starts. A squared parabolic lift lands with zero
vertical velocity. The root follows the torso and the hock flexes before
toe-off. The same equations run at every LOD. Glider outer wings fold with
decreasing speed. Burrower front claws lift farther during recovery.

The existing fourth orientation float can be a static phaseOffset or live
gaitPhase. The pass selects the clock once per batch using the same precedence
as the packers. No new instance fields, buffers, passes, draws or frame
allocations. Reduced motion suppresses leg motion and freezes wing beats.

## Reproduction

Run `cd packages/render && pnpm exec vitest run --reporter=verbose src/fauna`.
46 tests passed in Chromium SwiftShader and Node. The compute probe calls
production WGSL for a 2 m grazer and a 0.5 m burrower, including wrap.
The modular scene checks idle, walk, pause, turn, reduced motion and fallback.
512 mixed instances gave 174 visible and 12 calls, 0.705 ms CPU frame time
in one software run. The dense software case drew 192 with 17 calls.
No hardware timestamps were available.

For the drift comparison, sample the local origin of part 1 at 1,001 equally
spaced points over one new stride on a plane. Use the amber-hollow catalog
grazer (genome 1230359982, length 1.56784575 m, cruise 5.2231074 m/s),
speed 1.1 m/s, initial phase and time zero. At fraction t, gait = 2πt/24,
distance = gait × 1.2 × length / 0.45, time = distance / speed. Read back
distance + length × animatedX from WebGPU. The old near shader's grounded
samples (527–1000, zero lift) spanned 0.373655 m. The new stance (0–560)
spanned 0.000000149 m. Over the same first 56% the old span including swing
was 0.782679 m. These are shader samples, excluding sim tick jitter,
turning and the rest blend below 12% cruise speed.

For the fixed camera use /wb/render/fauna.html?ring=amber-hollow&species=0&angle=side&dist=3.65&gait=1&spin=0&lod=0&play=0&hud=0
at 768×432. In a local harness replace the specimen batch's phaseOffset
with gaitPhase, start at (s,u) = (-1.4,0.14) m and advance at 60 Hz for
4 s. Ramp from rest at 0.35 s to 1.1 m/s at 0.90 s, turn smoothly by
−1.27 radians between 2.15 and 3.30 s, brake linearly from 3 to 3.55 s.
Integrate position along yaw and gait as above. Sample every other frame
for 30 fps. These are scripted poses using live buffers, not real-time FPS.

## Outstanding

Ground placement probes in worldgen do not reach the live bridge as terrain
orientation. #6522 covers slope input. A single heading also cannot anchor
a foot through tight turns. The idle blend trades exact contact at very low
speed for a settled pose. Repeat the Low and High dense comparison on real
hardware, verify deployed opt-in and flag-off, and rerun after #6493 lands.

A separate before/after replay of the dense fixture (three frames per tier,
generated offsets passed as gaitPhase, abf6c03d0 and e71ecec6f) drew all
192 animals in 17 calls on both Low 320×180 and High 640×360 with no WebGPU
validation errors. Both tiers are now in pass.browser.test.ts. Cloudflare
reported a successful preview for e71ecec6f. The network proxy blocked the
HTTPS tunnel with 403 on two attempts, so deployment is unverified here.
