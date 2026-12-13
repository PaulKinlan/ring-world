// Zero-`@arcward/core` Render Worker bridge for `?flags=world-screens` (#4899, design 44):
// Lazily discovered by `apps/web/src/workers/render-bridges-lazy.ts` on `__arcwardWorldScreensPort`.
// Initializes HTML-in-canvas's dedicated host `OffscreenCanvas` on WebGPU inside the Render Worker,
// uploads transferred `ElementImage` / `ImageBitmap` screen captures directly into per-screen
// `GPUTexture`s via `WorldScreensPass.device`, and drives `WorldScreensPass.setScreens(...)`.
import type { RenderPass, RingKey, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type {
  RenderWorkerHooks,
  WorldScreenInput,
  WorldScreenPose,
  WorldScreensPass,
} from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import type { WorldScreenTransferFrame } from '@arcward/ui';

export const WORLD_SCREENS_BRIDGE_PASS_NAME = 'world-screens';
const GPU_TEX_USAGE_TEXTURE_BINDING = 0x04;
const GPU_TEX_USAGE_COPY_DST = 0x02;
const GPU_TEX_USAGE_RENDER_ATTACHMENT = 0x10;
const SCREEN_TEX_USAGE =
  GPU_TEX_USAGE_TEXTURE_BINDING | GPU_TEX_USAGE_COPY_DST | GPU_TEX_USAGE_RENDER_ATTACHMENT;

export interface WorldScreenBridgeDesc {
  readonly id: string;
  readonly pose: WorldScreenPose;
  readonly sizeM: readonly [number, number];
  readonly version?: number;
}

export interface WorldScreensPortMessage {
  readonly __arcwardWorldScreensPort: true;
  readonly port: MessagePort;
}

export type WorldScreensPortPayload =
  | {
      readonly type: 'initHostCanvas';
      readonly offscreen: OffscreenCanvas;
    }
  | {
      readonly type: 'uploadFrame';
      readonly ringKey: RingKey;
      readonly frame: WorldScreenTransferFrame;
    }
  | {
      readonly type: 'setScreens';
      readonly ringKey: RingKey;
      readonly screens: readonly WorldScreenBridgeDesc[];
    }
  | {
      readonly type: 'clear';
    };

interface ExperimentalGpuQueue extends GPUQueue {
  drawElementImageToTexture?(
    source: {
      readonly source: unknown;
      readonly sourceX?: number;
      readonly sourceY?: number;
      readonly sourceWidth?: number;
      readonly sourceHeight?: number;
    },
    destination: {
      readonly texture: GPUTexture;
      readonly size?: { readonly width: number; readonly height: number };
    },
  ): void;
  copyElementImageToTexture?(...args: unknown[]): void;
}

interface StoredScreenTexture {
  texture: GPUTexture;
  widthPx: number;
  heightPx: number;
  version: number;
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

export function isWorldScreensPortMessage(value: unknown): value is WorldScreensPortMessage {
  if (own(value, '__arcwardWorldScreensPort') !== true) return false;
  const port = own(value, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

function isWorldScreensPass(pass: RenderPass | undefined): pass is RenderPass & WorldScreensPass {
  return Boolean(
    pass &&
      pass.name === WORLD_SCREENS_BRIDGE_PASS_NAME &&
      typeof (pass as Partial<WorldScreensPass>).setScreens === 'function',
  );
}

function closeTransferFrame(frame: WorldScreenTransferFrame): void {
  try {
    const payload = frame.payload as {
      image?: { close?: () => void };
      bitmap?: { close?: () => void };
    };
    payload.image?.close?.();
    payload.bitmap?.close?.();
  } catch {
    // Ignore close errors on already-transferred handles.
  }
}

function uploadFrameToTexture(
  queue: GPUQueue,
  texture: GPUTexture,
  frame: WorldScreenTransferFrame,
): boolean {
  const q = queue as ExperimentalGpuQueue;
  const w = Math.max(1, Math.round(frame.widthPx));
  const h = Math.max(1, Math.round(frame.heightPx));
  try {
    if (frame.payload.kind === 'element-image') {
      const img = frame.payload.image;
      if (typeof q.drawElementImageToTexture === 'function') {
        q.drawElementImageToTexture(
          { source: img, sourceX: 0, sourceY: 0, sourceWidth: w, sourceHeight: h },
          { texture, size: { width: w, height: h } },
        );
        return true;
      }
      if (typeof q.copyElementImageToTexture === 'function') {
        q.copyElementImageToTexture(
          { source: img },
          { destination: { texture }, width: w, height: h },
        );
        return true;
      }
      return false;
    }
    if (frame.payload.kind === 'bitmap' && typeof q.copyExternalImageToTexture === 'function') {
      q.copyExternalImageToTexture({ source: frame.payload.bitmap }, { texture }, [w, h]);
      return true;
    }
    return false;
  } catch (err) {
    obs.error(err, { source: 'world-screens-render-bridge', step: 'upload' });
    return false;
  } finally {
    closeTransferFrame(frame);
  }
}

export function attachWorldScreensRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let device: GPUDevice | null = null;
  let pass: (RenderPass & WorldScreensPass) | null = null;
  let activeRingKey: RingKey | null = null;
  let latestScreens: readonly WorldScreenBridgeDesc[] = [];
  let hostOffscreen: OffscreenCanvas | null = null;
  let hostGpuCtx: GPUCanvasContext | null = null;
  let pendingFrame: { readonly ringKey: RingKey; readonly frame: WorldScreenTransferFrame } | null =
    null;
  const textures = new Map<string, StoredScreenTexture>();

  const destroyTextures = (): void => {
    for (const entry of textures.values()) {
      try {
        entry.texture.destroy();
      } catch {
        // Ignore already-destroyed GPU textures.
      }
    }
    textures.clear();
  };

  const applyScreens = (): void => {
    if (!pass) return;
    if (latestScreens.length === 0) {
      pass.setScreens([]);
      return;
    }
    const items: WorldScreenInput[] = [];
    for (let i = 0; i < latestScreens.length; i++) {
      const desc = latestScreens[i];
      if (!desc) continue;
      const tex = textures.get(desc.id);
      if (!tex) continue;
      items.push({
        id: desc.id,
        pose: desc.pose,
        sizeM: desc.sizeM,
        texture: tex.texture,
        version: desc.version ?? tex.version,
      });
    }
    pass.setScreens(items);
  };

  const initHostOffscreen = (dev: GPUDevice | null): void => {
    if (!hostOffscreen) return;
    try {
      // Retain & configure HTML-in-canvas's dedicated host OffscreenCanvas on WebGPU inside this
      // worker so `queue.drawElementImageToTexture` can resolve `ElementImage` backing contexts.
      hostGpuCtx ??= hostOffscreen.getContext('webgpu');
      if (dev && hostGpuCtx && typeof hostGpuCtx.configure === 'function') {
        const format =
          typeof navigator !== 'undefined' &&
          typeof navigator.gpu?.getPreferredCanvasFormat === 'function'
            ? navigator.gpu.getPreferredCanvasFormat()
            : 'bgra8unorm';
        hostGpuCtx.configure({
          device: dev,
          format,
          alphaMode: 'premultiplied',
        });
      }
    } catch (err) {
      obs.error(err, { source: 'world-screens-render-bridge', step: 'initHostCanvas' });
    }
  };

  const uploadWithDevice = (dev: GPUDevice, rk: RingKey, frame: WorldScreenTransferFrame): void => {
    if (!activeRingKey || rk !== activeRingKey) {
      closeTransferFrame(frame);
      return;
    }
    const w = Math.max(1, Math.round(frame.widthPx));
    const h = Math.max(1, Math.round(frame.heightPx));
    const stored = textures.get(frame.screenId);
    if (!stored || stored.widthPx !== w || stored.heightPx !== h) {
      let texture: GPUTexture;
      try {
        stored?.texture.destroy();
        texture = dev.createTexture({
          label: `world-screen:${frame.screenId}`,
          size: { width: w, height: h },
          format: 'rgba8unorm',
          usage: SCREEN_TEX_USAGE,
        });
      } catch (err) {
        textures.delete(frame.screenId);
        closeTransferFrame(frame);
        obs.error(err, {
          source: 'world-screens-render-bridge',
          step: 'createTexture',
          screenId: frame.screenId,
        });
        applyScreens();
        return;
      }
      // Only publish a new texture once it has pixels. A resize retired the old one.
      if (uploadFrameToTexture(dev.queue, texture, frame)) {
        textures.set(frame.screenId, { texture, widthPx: w, heightPx: h, version: frame.version });
      } else {
        textures.delete(frame.screenId);
        texture.destroy();
      }
    } else {
      if (!uploadFrameToTexture(dev.queue, stored.texture, frame)) return;
      stored.version = frame.version;
    }
    applyScreens();
  };

  const handlePayload = (payload: WorldScreensPortPayload): void => {
    if (!payload || typeof payload !== 'object') return;
    switch (payload.type) {
      case 'initHostCanvas': {
        hostOffscreen = payload.offscreen;
        hostGpuCtx = null;
        initHostOffscreen(device);
        return;
      }
      case 'uploadFrame': {
        if (!activeRingKey || payload.ringKey !== activeRingKey) {
          closeTransferFrame(payload.frame);
          return;
        }
        if (!device) {
          if (pendingFrame) closeTransferFrame(pendingFrame.frame);
          pendingFrame = { ringKey: payload.ringKey, frame: payload.frame };
          return;
        }
        uploadWithDevice(device, payload.ringKey, payload.frame);
        return;
      }
      case 'setScreens': {
        if (!activeRingKey || payload.ringKey !== activeRingKey) return;
        latestScreens = Array.isArray(payload.screens) ? payload.screens : [];
        applyScreens();
        return;
      }
      case 'clear': {
        latestScreens = [];
        if (pendingFrame) {
          closeTransferFrame(pendingFrame.frame);
          pendingFrame = null;
        }
        applyScreens();
        destroyTextures();
      }
    }
  };

  let activePort: MessagePort | null = null;
  const attachPort = (port: MessagePort): void => {
    if (activePort === port) return;
    activePort = port;
    port.addEventListener('message', (ev: MessageEvent<WorldScreensPortPayload>) => {
      handlePayload(ev.data);
    });
    port.start?.();
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (isWorldScreensPortMessage(ev.data)) {
      attachPort(ev.data.port);
    }
  });

  return {
    ...baseHooks,
    onInit(init) {
      baseHooks.onInit?.(init);
    },
    onRing(spec) {
      baseHooks.onRing?.(spec);
      activeRingKey = ringKey(spec);
      latestScreens = [];
      if (pendingFrame) {
        closeTransferFrame(pendingFrame.frame);
        pendingFrame = null;
      }
      pass?.setScreens([]);
    },
    onPasses(passes, spec) {
      baseHooks.onPasses?.(passes, spec);
      activeRingKey = ringKey(spec);
      pass = null;
      for (let i = 0; i < passes.length; i++) {
        const candidate = passes[i];
        if (isWorldScreensPass(candidate)) {
          pass = candidate;
          break;
        }
      }
      const nextDevice = pass?.device ?? null;
      const deviceChanged = nextDevice !== device;
      if (deviceChanged) {
        destroyTextures();
        device = nextDevice;
      }
      if (device && hostOffscreen && (deviceChanged || !hostGpuCtx)) {
        initHostOffscreen(device);
      }
      if (device && pendingFrame) {
        const pf = pendingFrame;
        pendingFrame = null;
        uploadWithDevice(device, pf.ringKey, pf.frame);
      }
      applyScreens();
    },
  };
}
