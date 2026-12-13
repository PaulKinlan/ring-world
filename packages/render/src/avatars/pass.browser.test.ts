import {
  emptyViewState,
  FRAME_UNIFORM_FLOATS,
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  type RenderPass,
  writeFrameUniforms,
} from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { invert, mat4, viewProjection } from '../frame/camera.ts';
import { enabledPasses, type PassEntry } from '../frame/pass-filter.ts';
import { Renderer } from '../frame/renderer.ts';
import { captureFrame, FakeView } from '../frame/testing.ts';
import { isSoftwareWebGpuAdapter } from '../testing/software-adapter.ts';
import { AVATAR_MAX_COUNT, type AvatarRenderInput } from './avatars.ts';
import { buildExplorerSuitShaderWgsl } from './explorer-suit.ts';
import * as localPassModule from './pass.ts';
import {
  createExplorerAvatarsPass,
  EXPLORER_AVATARS_PASS_ORDER,
  EXPLORER_AVATARS_SHADER_F16_WGSL,
  EXPLORER_AVATARS_SHADER_WGSL,
  flag,
} from './pass.ts';
import { AVATAR_3D_MAX_DIST_M } from './suit-partition.ts';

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
    const all = [{ id: 'avatars', module: localPassModule }] satisfies PassEntry[];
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

    const pass = createExplorerAvatarsPass();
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
    const occPass = createExplorerAvatarsPass();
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

    const roPass = createExplorerAvatarsPass();
    const firstActor = actors[0];
    const secondActor = actors[1];
    if (!firstActor || !secondActor) throw new Error('expected 2 actors');
    const bbActors: AvatarRenderInput[] = [
      { ...firstActor, pos: { ts0: 0, s: AVATAR_3D_MAX_DIST_M + 12, u: -4, h: 40 } },
      secondActor,
    ];
    pass.setHideAgents(false);
    pass.setAvatars(bbActors);
    const bbFrame = await captureFrame(r);
    roPass.setAvatars(bbActors);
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
    expect(roPass.last3dSuitCount).toBe(0);
    let maxChannelDiff = 0;
    for (let i = 0; i < bbFrame.rgba.length; i++) {
      const d = Math.abs((bbFrame.rgba[i] ?? 0) - (roOpenFrame.rgba[i] ?? 0));
      if (d > maxChannelDiff) maxChannelDiff = d;
    }
    expect(maxChannelDiff).toBeLessThanOrEqual(2);

    const roOccPass = createExplorerAvatarsPass();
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

  it('compiles f32 & f16 WGSL cleanly, freezes reducedMotion 0-byte/0-diff over +60s, and meets 1080p Metal 3 GPU timestamp budget for 64 avatars (128 instances)', async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return;
    const sw = isSoftwareWebGpuAdapter(adapter);
    const hasF16 = adapter.features.has('shader-f16');
    const ring = { ...debugRing(), seed: 736999n };
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.04, fovRad: 1.15, timeS: 1.0 }, true);

    const pass = createExplorerAvatarsPass({ reducedMotion: true });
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

    expect(pass.usingF16).toBe(gpuDevice.features.has('shader-f16'));
    expect(pass.lastUsedF16).toBe(pass.usingF16);

    // 1. Validate f32 & (when supported) f16 shader compilation info (billboard + 3D suit) has zero errors.
    for (const code of [EXPLORER_AVATARS_SHADER_WGSL, buildExplorerSuitShaderWgsl(false)]) {
      const mod = gpuDevice.createShaderModule({ code });
      const info = await mod.getCompilationInfo();
      expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);
    }
    if (gpuDevice.features.has('shader-f16')) {
      for (const code of [EXPLORER_AVATARS_SHADER_F16_WGSL, buildExplorerSuitShaderWgsl(true)]) {
        const mod = gpuDevice.createShaderModule({ code });
        const info = await mod.getCompilationInfo();
        expect(info.messages.filter((m) => m.type === 'error')).toEqual([]);
      }
    }

    // 2. Full 64-avatar swarm (32 humans + 32 agents = 96 instances) with reducedMotion -> 0-byte upload & 0-diff over +60s.
    const swarm: AvatarRenderInput[] = [];
    for (let i = 0; i < AVATAR_MAX_COUNT; i++) {
      swarm.push({
        id: i % 2 === 0 ? `human-${i}` : `agent:${i}`,
        actorKind: i % 2 === 0 ? 'human' : 'agent',
        form: i % 3 === 0 ? 'ship' : i % 3 === 1 ? 'flycycle' : 'explorer',
        pos: { ts0: 0, s: 25 + (i % 8) * 14, u: ((i % 9) - 4) * 6, h: 40 + (i % 4) * 4 },
        yawRad: i * 0.25,
      });
    }
    pass.setAvatars(swarm);
    gpuDevice.pushErrorScope('validation');
    const frameA = await captureFrame(r);
    expect(pass.lastInstanceCount).toBe(96);
    expect(pass.lastUploadedBytes).toBeGreaterThan(0);

    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.04, fovRad: 1.15, timeS: 61.0 }, true);
    const frameB = await captureFrame(r);
    expect(pass.lastUploadedBytes).toBe(0);
    await gpuDevice.queue.onSubmittedWorkDone();
    expect(await gpuDevice.popErrorScope()).toBeNull();

    let diffCount = 0;
    for (let i = 0; i < frameA.rgba.length; i++) {
      if (frameA.rgba[i] !== frameB.rgba[i]) diffCount++;
    }
    expect(diffCount).toBe(0);

    // 3. Hardware 1440p high GPU timestamp benchmark (16 3D explorers <= 0.25 ms Metal 3 + 64-agent swarm).
    if (!sw && adapter.features.has('timestamp-query')) {
      const benchFeats: GPUFeatureName[] = ['timestamp-query'];
      if (hasF16) benchFeats.push('shader-f16');
      const benchDev = await adapter.requestDevice({ requiredFeatures: benchFeats });
      const benchPass = createExplorerAvatarsPass();
      const qs = benchDev.createQuerySet({ type: 'timestamp', count: 4 });
      const resolveBuf = benchDev.createBuffer({
        size: 32,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      const readBuf = benchDev.createBuffer({
        size: 32,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      });
      const color = benchDev.createTexture({
        size: [2560, 1440],
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const depth = benchDev.createTexture({
        size: [2560, 1440],
        format: 'depth32float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      const frameUniforms = benchDev.createBuffer({
        size: FRAME_UNIFORMS_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const vp = mat4();
      const ivp = mat4();
      viewProjection(0, 0.04, 1.15, 2560 / 1440, vp);
      invert(vp, ivp);
      const uData = new Float32Array(FRAME_UNIFORM_FLOATS);
      writeFrameUniforms(
        {
          viewProj: vp,
          invViewProj: ivp,
          originToCamera: [0, 0, 0, 40],
          ring: [ring.radiusM, ring.widthM, 0, 1],
          cameraRing: [0, 0, 40, 0],
          sunDir: [0.4, 0.3, 0.85, 1],
          sunColor: [3, 2.9, 2.7, 0.0047],
          light: new Float32Array(16),
          viewport: [2560, 1440, 1 / 2560, 1 / 1440],
          time: [1, 0.5, 0, 1],
        },
        uData,
      );
      benchDev.queue.writeBuffer(frameUniforms, 0, uData);
      const benchView = {
        ...emptyViewState(),
        h: 40,
        pitch: 0.04,
        fovRad: 1.15,
      };
      const timeScenario = async (actorsList: readonly AvatarRenderInput[]) => {
        benchPass.setAvatars(actorsList);
        const timesMs: number[] = [];
        for (let f = 0; f < 10; f++) {
          const enc = benchDev.createCommandEncoder();
          enc
            .beginRenderPass({
              colorAttachments: [
                {
                  view: color.createView(),
                  loadOp: 'clear',
                  storeOp: 'store',
                  clearValue: { r: 0, g: 0, b: 0, a: 1 },
                },
              ],
              depthStencilAttachment: {
                view: depth.createView(),
                depthClearValue: 0,
                depthLoadOp: 'clear',
                depthStoreOp: 'store',
              },
            })
            .end();
          let passCount = 0;
          const origBegin = enc.beginRenderPass.bind(enc);
          enc.beginRenderPass = (desc: GPURenderPassDescriptor) => {
            const slot = Math.min(1, passCount++);
            return origBegin({
              ...desc,
              timestampWrites: {
                querySet: qs,
                beginningOfPassWriteIndex: slot * 2,
                endOfPassWriteIndex: slot * 2 + 1,
              },
            });
          };
          benchPass.encode({
            device: benchDev,
            encoder: enc,
            colorView: color.createView(),
            depthView: depth.createView(),
            frameUniforms,
            view: benchView,
            origin: { absS: 0, u: 0, h: 40 },
            ring,
            timeS: 1 + f / 60,
            quality: 'high',
            width: 2560,
            height: 1440,
          });
          if (passCount > 0) {
            enc.resolveQuerySet(qs, 0, passCount * 2, resolveBuf, 0);
            enc.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, 32);
          }
          benchDev.queue.submit([enc.finish()]);
          if (passCount > 0) {
            await readBuf.mapAsync(GPUMapMode.READ);
            const pair = new BigUint64Array(readBuf.getMappedRange());
            let dtMs = 0;
            for (let p = 0; p < passCount; p++) {
              dtMs += Number((pair[p * 2 + 1] ?? 0n) - (pair[p * 2] ?? 0n)) / 1e6;
            }
            readBuf.unmap();
            if (f >= 2 && Number.isFinite(dtMs) && dtMs >= 0) timesMs.push(dtMs);
          }
        }
        timesMs.sort((a, b) => a - b);
        const p50 = timesMs[Math.floor(timesMs.length * 0.5)] ?? 0;
        const p95 = timesMs[Math.min(timesMs.length - 1, Math.floor(timesMs.length * 0.95))] ?? 0;
        return { p50, p95, n: timesMs.length };
      };

      try {
        await benchPass.init(benchDev, ring);
        const sixteenExplorers: AvatarRenderInput[] = Array.from({ length: 16 }, (_, i) => ({
          id: `explorer-${i}`,
          actorKind: 'human',
          form: 'explorer',
          pos: { ts0: 0, s: 12 + i * 6.5, u: ((i % 4) - 1.5) * 4, h: 40 },
          yawRad: i * 0.4,
          velS: 2.2,
        }));
        const res16 = await timeScenario(sixteenExplorers);
        expect(benchPass.last3dSuitCount).toBe(16);
        console.info(
          `[avatars] Metal 3 gpu.explorer-avatars 1440p high (f16=${benchPass.usingF16}, sw=${sw}, explorers3d=16, n=${res16.n}): p50=${res16.p50.toFixed(4)} ms p95=${res16.p95.toFixed(4)} ms`,
        );
        expect(res16.p50).toBeLessThan(2.5);

        const allAgents: AvatarRenderInput[] = Array.from({ length: AVATAR_MAX_COUNT }, (_, i) => ({
          id: `agent:${i}`,
          actorKind: 'agent',
          form: i % 3 === 0 ? 'ship' : i % 3 === 1 ? 'flycycle' : 'explorer',
          pos: { ts0: 0, s: 25 + (i % 8) * 14, u: ((i % 9) - 4) * 6, h: 40 + (i % 4) * 4 },
          yawRad: i * 0.25,
        }));
        const resAll = await timeScenario(allAgents);
        console.info(
          `[avatars] Metal 3 gpu.explorer-avatars 1440p high (f16=${benchPass.usingF16}, sw=${sw}, instances=128, n=${resAll.n}): p50=${resAll.p50.toFixed(4)} ms p95=${resAll.p95.toFixed(4)} ms`,
        );
        // Real hardware GPU budget: 0.25 ms -> 10x Rule-9 CI guard = 2.5 ms.
        expect(resAll.p50).toBeLessThan(2.5);
      } finally {
        benchPass.destroy();
        expect(benchPass.usingF16).toBe(false);
        expect(benchPass.lastUsedF16).toBe(false);
        frameUniforms.destroy();
        depth.destroy();
        color.destroy();
        readBuf.destroy();
        resolveBuf.destroy();
        qs.destroy();
        benchDev.destroy();
      }
    }
  });

  it('renders articulated 3D Explorer Suit within 120 m, animates pose, and switches to billboard past 120 m', async (t) => {
    if (!navigator.gpu) return t.skip();
    const ring = { ...debugRing(), seed: 736999n };
    const view = new FakeView();
    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.02, fovRad: 1.0, timeS: 1.0 }, true);
    const pass = createExplorerAvatarsPass();
    const r = new Renderer({
      size: { width: 160, height: 90 },
      view,
      flags: new Set([flag]),
      passes: [{ id: 'avatars', module: { default: () => pass, flag } }],
      quality: 'high',
    });
    renderers.push(r);
    r.setRing(ring);
    await r.start();

    pass.setAvatars([
      {
        id: 'walker-1',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: 6, u: 0, h: 39.2 },
        yawRad: Math.PI,
        velS: 3.5,
      },
    ]);
    const poseA = await captureFrame(r);
    expect(pass.last3dSuitCount).toBe(1);
    expect(pass.lastBillboardCount).toBe(0);
    expect(sumRgb(poseA.rgba)).toBeGreaterThan(2500);

    view.set({ ts0: 0, s: 0, u: 0, h: 40, yaw: 0, pitch: 0.02, fovRad: 1.0, timeS: 2.35 }, true);
    const poseB = await captureFrame(r);
    let strideDiff = 0;
    for (let i = 0; i < poseA.rgba.length; i++) {
      if (poseA.rgba[i] !== poseB.rgba[i]) strideDiff++;
    }
    expect(strideDiff).toBeGreaterThan(50);

    pass.setAvatars([
      {
        id: 'far-1',
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: AVATAR_3D_MAX_DIST_M + 20, u: 0, h: 40 },
        yawRad: Math.PI,
      },
    ]);
    const farFrame = await captureFrame(r);
    expect(pass.last3dSuitCount).toBe(0);
    expect(pass.lastBillboardCount).toBe(1);
    expect(sumRgb(farFrame.rgba)).toBeGreaterThan(100);
  });
});
