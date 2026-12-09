import { PASS_ORDER, type RenderPass } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import type { AvatarRenderInput } from './avatars.ts';
import createExplorerAvatarsPass, {
  EXPLORER_AVATARS_PASS_ORDER,
  type ExplorerAvatarsPass,
  flag,
} from './pass.ts';

function sumRgb(rgba: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    total += (rgba[i] ?? 0) + (rgba[i + 1] ?? 0) + (rgba[i + 2] ?? 0);
  }
  return total;
}

function nearDepthOccluderPass(): RenderPass {
  return {
    name: 'test-near-occluder',
    order: 200,
    async init() {},
    setRing() {},
    encode(ctx) {
      const rp = ctx.encoder.beginRenderPass({
        colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: ctx.depthView,
          depthClearValue: 0.99,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      rp.end();
    },
    destroy() {},
  };
}

describe('ExplorerAvatarsPass (WebGPU, ?flags=explorer-avatars)', () => {
  const renderers: Renderer[] = [];

  afterEach(() => {
    while (renderers.length > 0) renderers.pop()?.destroy();
  });

  it('renders human + AI-Agent avatars with distinct diamond emblem, honors hideAgents, occlusion & 0-draw idle', async () => {
    const all = discoverPasses();
    expect(enabledPasses(all, new Set()).some((p) => p.id === 'avatars')).toBe(false);
    expect(enabledPasses(all, new Set([flag])).some((p) => p.id === 'avatars')).toBe(true);
    expect(EXPLORER_AVATARS_PASS_ORDER).toBe(PASS_ORDER.clouds + 39);

    const ring = { ...debugRing(), seed: 736999n };
    const view = new FakeView();
    view.set(
      {
        ts0: 0,
        s: 0,
        u: 0,
        h: 40,
        yaw: 0,
        pitch: 0.04,
        fovRad: 1.15,
        timeS: 2.5,
      },
      true,
    );

    const pass = createExplorerAvatarsPass() as ExplorerAvatarsPass;
    let device: GPUDevice | null = null;

    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'avatars', module: { default: () => pass, flag } }],
      quality: 'high',
      onDevice: (gpu) => {
        device = gpu.device;
      },
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    if (!device) throw new Error('WebGPU device unavailable');
    const gpuDevice = device as GPUDevice;

    // 1. Empty avatar list -> 0 draws, 0 pixels.
    const emptyFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('empty');
    expect(sumRgb(emptyFrame.rgba)).toBe(0);

    // 2. Render 1 human explorer + 1 AI-Agent flycycle (2 body + 1 diamond emblem = 3 instances).
    const actors: AvatarRenderInput[] = [
      {
        id: 'human-alice',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: 28, u: -4, h: 40 },
        yawRad: Math.PI,
      },
      {
        id: 'agent:scout-01',
        actorKind: 'agent',
        form: 'flycycle',
        pos: { ts0: 0, s: 32, u: 5, h: 42 },
        yawRad: 0.2,
        velS: 24,
      },
    ];
    pass.setAvatars(actors);

    gpuDevice.pushErrorScope('validation');
    const bothFrame = await captureFrame(r);
    await gpuDevice.queue.onSubmittedWorkDone();
    expect(await gpuDevice.popErrorScope()).toBeNull();

    const bothEnergy = sumRgb(bothFrame.rgba);
    expect(pass.lastActive).toBe(true);
    expect(pass.lastHumanCount).toBe(1);
    expect(pass.lastAgentCount).toBe(1);
    expect(pass.lastAgentEmblemCount).toBe(1);
    expect(pass.lastInstanceCount).toBe(3);
    expect(bothEnergy).toBeGreaterThan(2000);

    // 3. Human sovereignty: hideAgents removes the AI-Agent body + diamond emblem cleanly.
    pass.setHideAgents(true);
    const humansOnlyFrame = await captureFrame(r);
    const humansOnlyEnergy = sumRgb(humansOnlyFrame.rgba);
    expect(pass.lastHumanCount).toBe(1);
    expect(pass.lastAgentCount).toBe(0);
    expect(pass.lastAgentEmblemCount).toBe(0);
    expect(pass.lastInstanceCount).toBe(1);
    expect(humansOnlyEnergy).toBeGreaterThan(200);
    expect(humansOnlyEnergy).toBeLessThan(bothEnergy);

    // 4. Agent-only list with hideAgents=true emits 0 GPU draws & 0 pixels.
    pass.setAvatars([actors[1] as AvatarRenderInput]);
    const filteredFrame = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(0);
    expect(pass.lastSkipReason).toBe('filtered');
    expect(sumRgb(filteredFrame.rgba)).toBe(0);

    // 5. Reversed-Z depth occlusion hides avatars cleanly behind a near foreground depth wall.
    const occPass = createExplorerAvatarsPass() as ExplorerAvatarsPass;
    occPass.setAvatars(actors);
    const rOcc = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'avatars', module: { default: () => occPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rOcc);
    rOcc.setRing(ring);
    await rOcc.start();
    const occFrame = await captureFrame(rOcc);
    expect(occPass.lastInstanceCount).toBe(3);
    expect(sumRgb(occFrame.rgba)).toBe(0);

    // 6. Hardware Early-Z (hasReadOnlyDepth: true, AV_HW_DEPTH=1) matches depthless parity and occludes cleanly.
    const roHost = (): RenderPass => ({
      name: 'test-ro-avatars-host',
      order: PASS_ORDER.clouds,
      async init() {},
      setRing() {},
      encode(ctx) {
        const rp = ctx.encoder.beginRenderPass({
          label: 'ro-avatars-host',
          colorAttachments: [{ view: ctx.colorView, loadOp: 'load', storeOp: 'store' }],
          depthStencilAttachment: { view: ctx.depthView, depthReadOnly: true },
        });
        rp.end();
      },
      destroy() {},
    });

    const roPass = createExplorerAvatarsPass() as ExplorerAvatarsPass;
    roPass.setAvatars(actors);
    let roDevice: GPUDevice | null = null;
    const rRoOpen = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'test-ro-avatars-host', module: { default: roHost } },
        { id: 'avatars', module: { default: () => roPass, flag } },
      ],
      quality: 'high',
      onDevice: (gpu) => {
        roDevice = gpu.device;
      },
    });
    renderers.push(rRoOpen);
    rRoOpen.setRing(ring);
    await rRoOpen.start();
    const roGpu = roDevice as unknown as GPUDevice;
    roGpu.pushErrorScope('validation');
    const roOpenFrame = await captureFrame(rRoOpen);
    await roGpu.queue.onSubmittedWorkDone();
    expect(await roGpu.popErrorScope()).toBeNull();
    expect(roPass.lastCoalesced).toBe(true);
    let maxChannelDiff = 0;
    for (let i = 0; i < bothFrame.rgba.length; i++) {
      const d = Math.abs((bothFrame.rgba[i] ?? 0) - (roOpenFrame.rgba[i] ?? 0));
      if (d > maxChannelDiff) maxChannelDiff = d;
    }
    expect(maxChannelDiff).toBeLessThanOrEqual(2);

    const roOccPass = createExplorerAvatarsPass() as ExplorerAvatarsPass;
    roOccPass.setAvatars(actors);
    const rRoOcc = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [
        { id: 'occluder', module: { default: () => nearDepthOccluderPass() } },
        { id: 'test-ro-avatars-host', module: { default: roHost } },
        { id: 'avatars', module: { default: () => roOccPass, flag } },
      ],
      quality: 'high',
    });
    renderers.push(rRoOcc);
    rRoOcc.setRing(ring);
    await rRoOcc.start();
    const roOccFrame = await captureFrame(rRoOcc);
    expect(roOccPass.lastCoalesced).toBe(true);
    expect(sumRgb(roOccFrame.rgba)).toBe(0);
  });
});
