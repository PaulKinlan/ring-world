// Render Worker bridge for HTML-in-Canvas frosted-glass HUD (`#5378`, Design 66).
// Auto-discovered lazily by `apps/web/src/workers/render-bridges-lazy.ts` on `__arcwardGlassHudPort`.
// Uploads transferred panel `ElementImage` / `ImageBitmap` frames into per-panel `GPUTexture`s and
// drives `GlassHudPass` (`setPanels`, `setReducedMotion`, `setHighContrast`, `setActive`) with zero
// per-frame steady-state allocations and clean `uploadFailed` feedback for instant DOM fallback.
import type { RenderPass, RingKey, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { RenderWorkerHooks } from '@arcward/render';
import { ringKey } from '@arcward/ringspec';
import { uploadWorldScreenFrame, type WorldScreenTransferFrame } from '@arcward/ui';

export const GLASS_HUD_BRIDGE_PASS_NAME = 'glass-hud';
export const GLASS_HUD_PORT_FLAG = '__arcwardGlassHudPort';

const GPU_TEX_USAGE_COPY_DST = 0x02;
const GPU_TEX_USAGE_TEXTURE_BINDING = 0x04;
const GPU_TEX_USAGE_RENDER_ATTACHMENT = 0x10;
const PANEL_TEX_USAGE =
  GPU_TEX_USAGE_TEXTURE_BINDING | GPU_TEX_USAGE_COPY_DST | GPU_TEX_USAGE_RENDER_ATTACHMENT;

export interface GlassHudBridgeRectPx {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface GlassHudBridgePanelDesc {
  readonly id: string;
  readonly rectPx: GlassHudBridgeRectPx;
  readonly cornerRadiusPx?: number;
  readonly opacity?: number;
  readonly refractionPx?: number;
  readonly rimStrength?: number;
  readonly glassTint?: readonly [number, number, number];
  readonly visorCurvature?: number;
  readonly minScrimAlpha?: number;
  readonly accentGlow?: number;
  readonly version?: number;
}

export interface GlassHudRenderPreferences {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly highContrast?: boolean;
  readonly forcedColors?: boolean;
  readonly sunSheenScale?: number;
}

export interface GlassHudPassPanelInput {
  readonly id: string;
  readonly rectPx: GlassHudBridgeRectPx;
  readonly texture: GPUTexture;
  readonly version?: number;
  readonly cornerRadiusPx?: number;
  readonly opacity?: number;
  readonly refractionPx?: number;
  readonly rimStrength?: number;
  readonly glassTint?: readonly [number, number, number];
  readonly visorCurvature?: number;
  readonly premultipliedAlpha?: boolean;
  readonly srgbEncoded?: boolean;
  readonly minScrimAlpha?: number;
  readonly accentGlow?: number;
}

/** Structural contract satisfied by `@arcward/render`'s `GlassHudPass`. */
export interface GlassHudPassLike {
  readonly name: string;
  readonly device?: GPUDevice | null;
  setPanels(panels: readonly GlassHudPassPanelInput[]): void;
  setActive?(active: boolean): void;
  setReducedMotion?(reduced: boolean): void;
  setHighContrast?(highContrast: boolean): void;
  setSunSheenScale?(scale: number): void;
}

export interface GlassHudPortMessage {
  readonly __arcwardGlassHudPort: true;
  readonly port: MessagePort;
}

export type GlassHudPortPayload =
  | {
      readonly type: 'initHostCanvas';
      readonly offscreen: OffscreenCanvas;
    }
  | {
      readonly type: 'uploadPanel';
      readonly ringKey: RingKey;
      readonly panelId: string;
      readonly version: number;
      readonly frame: WorldScreenTransferFrame;
    }
  | {
      readonly type: 'setPanels';
      readonly ringKey: RingKey;
      readonly panels: readonly GlassHudBridgePanelDesc[];
      readonly preferences?: GlassHudRenderPreferences;
    }
  | {
      readonly type: 'clear';
    };

export interface GlassHudBridgeFeedback {
  readonly type: 'uploadFailed';
  readonly panelId: string;
  readonly reason: string;
}

export interface AttachGlassHudBridgeOptions {
  readonly device?: GPUDevice | null;
}

interface StoredPanelTexture {
  texture: GPUTexture;
  widthPx: number;
  heightPx: number;
  version: number;
}

interface PendingUpload {
  readonly ringKey: RingKey;
  readonly panelId: string;
  readonly version: number;
  readonly frame: WorldScreenTransferFrame;
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

export function isGlassHudPortMessage(value: unknown): value is GlassHudPortMessage {
  if (own(value, GLASS_HUD_PORT_FLAG) !== true) return false;
  const port = own(value, 'port');
  return (
    typeof port === 'object' &&
    port !== null &&
    !Array.isArray(port) &&
    typeof (port as Partial<MessagePort>).addEventListener === 'function'
  );
}

function isGlassHudPass(pass: RenderPass | undefined): pass is RenderPass & GlassHudPassLike {
  return Boolean(
    pass &&
      pass.name === GLASS_HUD_BRIDGE_PASS_NAME &&
      typeof (pass as Partial<GlassHudPassLike>).setPanels === 'function',
  );
}

function findDeviceInPasses(passes: readonly RenderPass[]): GPUDevice | null {
  for (let i = 0; i < passes.length; i++) {
    const dev = (passes[i] as { readonly device?: GPUDevice | null } | undefined)?.device;
    if (dev) return dev;
  }
  return null;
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
    // Ignore close errors on already-transferred or closed handles.
  }
}

export function attachGlassHudRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
  options: AttachGlassHudBridgeOptions = {},
): RenderWorkerHooks {
  let device: GPUDevice | null = options.device ?? null;
  let pass: (RenderPass & GlassHudPassLike) | null = null;
  let activeRingKey: RingKey | null = null;
  let latestPanels: readonly GlassHudBridgePanelDesc[] = [];
  let prefs: GlassHudRenderPreferences = {};
  let hostOffscreen: OffscreenCanvas | null = null;
  let hostGpuCtx: GPUCanvasContext | null = null;
  let activePort: MessagePort | null = null;
  const pendingUploads = new Map<string, PendingUpload>();
  const textures = new Map<string, StoredPanelTexture>();

  const postFailure = (panelId: string, reason: string): void => {
    try {
      activePort?.postMessage({
        type: 'uploadFailed',
        panelId,
        reason,
      } satisfies GlassHudBridgeFeedback);
    } catch {
      // Ignore closed MessagePort errors.
    }
  };

  const destroyTextures = (): void => {
    for (const entry of textures.values()) {
      try {
        entry.texture.destroy();
      } catch {
        // Ignore lost-device texture teardown errors.
      }
    }
    textures.clear();
  };

  const clearPendingUploads = (): void => {
    for (const pending of pendingUploads.values()) {
      closeTransferFrame(pending.frame);
    }
    pendingUploads.clear();
  };

  const applyPreferences = (): void => {
    if (!pass) return;
    const isActive = prefs.active !== false && prefs.forcedColors !== true;
    pass.setActive?.(isActive);
    if (typeof prefs.reducedMotion === 'boolean') pass.setReducedMotion?.(prefs.reducedMotion);
    if (typeof prefs.highContrast === 'boolean') pass.setHighContrast?.(prefs.highContrast);
    if (typeof prefs.sunSheenScale === 'number') pass.setSunSheenScale?.(prefs.sunSheenScale);
  };

  const applyPanels = (): void => {
    if (!pass) return;
    applyPreferences();
    if (prefs.active === false || prefs.forcedColors === true || latestPanels.length === 0) {
      pass.setPanels([]);
      return;
    }
    const next: GlassHudPassPanelInput[] = [];
    for (let i = 0; i < latestPanels.length; i++) {
      const desc = latestPanels[i];
      if (!desc) continue;
      const tex = textures.get(desc.id);
      if (!tex) continue;
      next.push({
        id: desc.id,
        rectPx: desc.rectPx,
        texture: tex.texture,
        version: desc.version ?? tex.version,
        cornerRadiusPx: desc.cornerRadiusPx,
        opacity: desc.opacity,
        refractionPx: desc.refractionPx,
        rimStrength: desc.rimStrength,
        glassTint: desc.glassTint,
        visorCurvature: desc.visorCurvature,
        minScrimAlpha: desc.minScrimAlpha,
        accentGlow: desc.accentGlow,
        premultipliedAlpha: true,
      });
    }
    pass.setPanels(next);
  };

  const initHostOffscreen = (dev: GPUDevice | null): void => {
    if (!hostOffscreen) return;
    try {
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
      obs.error(err, { source: 'glass-hud-render-bridge', step: 'initHostCanvas' });
    }
  };

  const uploadWithDevice = (
    dev: GPUDevice,
    rk: RingKey,
    panelId: string,
    version: number,
    frame: WorldScreenTransferFrame,
  ): void => {
    if (!activeRingKey || rk !== activeRingKey) {
      closeTransferFrame(frame);
      return;
    }
    const w = Math.max(1, Math.round(frame.widthPx));
    const h = Math.max(1, Math.round(frame.heightPx));
    let stored = textures.get(panelId);
    if (!stored || stored.widthPx !== w || stored.heightPx !== h) {
      try {
        stored?.texture.destroy();
      } catch {
        // Ignore already-destroyed texture.
      }
      let texture: GPUTexture;
      try {
        texture = dev.createTexture({
          label: `glass-hud:${panelId}`,
          size: { width: w, height: h },
          format: 'rgba8unorm',
          usage: PANEL_TEX_USAGE,
        });
      } catch (err) {
        textures.delete(panelId);
        closeTransferFrame(frame);
        obs.error(err, { source: 'glass-hud-render-bridge', step: 'createTexture', panelId });
        postFailure(panelId, 'texture-allocation-failed');
        applyPanels();
        return;
      }
      stored = { texture, widthPx: w, heightPx: h, version };
      textures.set(panelId, stored);
    }

    let ok = false;
    try {
      ok = uploadWorldScreenFrame(dev.queue, stored.texture, frame);
    } finally {
      closeTransferFrame(frame);
    }

    if (!ok) {
      obs.error(new Error(`Glass HUD panel upload failed for ${panelId}`), {
        source: 'glass-hud-render-bridge',
        step: 'uploadPanel',
        panelId,
      });
      postFailure(panelId, 'upload-rejected');
      return;
    }
    stored.version = version;
    applyPanels();
  };

  const pruneRemovedPanelTextures = (panels: readonly GlassHudBridgePanelDesc[]): void => {
    if (textures.size === 0) return;
    const keep = new Set<string>();
    for (let i = 0; i < panels.length; i++) {
      const id = panels[i]?.id;
      if (id) keep.add(id);
    }
    for (const [id, entry] of textures.entries()) {
      if (!keep.has(id)) {
        try {
          entry.texture.destroy();
        } catch {
          // Ignore texture teardown errors.
        }
        textures.delete(id);
      }
    }
  };

  const handlePayload = (payload: GlassHudPortPayload): void => {
    if (!payload || typeof payload !== 'object') return;
    switch (payload.type) {
      case 'initHostCanvas': {
        hostOffscreen = payload.offscreen;
        hostGpuCtx = null;
        initHostOffscreen(device);
        return;
      }
      case 'uploadPanel': {
        if (!activeRingKey || payload.ringKey !== activeRingKey) {
          closeTransferFrame(payload.frame);
          return;
        }
        if (!device) {
          const prev = pendingUploads.get(payload.panelId);
          if (prev) closeTransferFrame(prev.frame);
          pendingUploads.set(payload.panelId, {
            ringKey: payload.ringKey,
            panelId: payload.panelId,
            version: payload.version,
            frame: payload.frame,
          });
          return;
        }
        uploadWithDevice(device, payload.ringKey, payload.panelId, payload.version, payload.frame);
        return;
      }
      case 'setPanels': {
        if (!activeRingKey || payload.ringKey !== activeRingKey) return;
        latestPanels = Array.isArray(payload.panels) ? payload.panels : [];
        if (payload.preferences) prefs = payload.preferences;
        pruneRemovedPanelTextures(latestPanels);
        applyPanels();
        return;
      }
      case 'clear': {
        latestPanels = [];
        prefs = {};
        clearPendingUploads();
        applyPanels();
        destroyTextures();
      }
    }
  };

  const attachPort = (port: MessagePort): void => {
    if (activePort === port) return;
    activePort = port;
    port.addEventListener('message', (ev: MessageEvent<GlassHudPortPayload>) => {
      handlePayload(ev.data);
    });
    port.start?.();
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    if (isGlassHudPortMessage(ev.data)) {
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
      latestPanels = [];
      clearPendingUploads();
      pass?.setPanels([]);
    },
    onPasses(passes, spec) {
      baseHooks.onPasses?.(passes, spec);
      activeRingKey = ringKey(spec);
      pass = null;
      for (let i = 0; i < passes.length; i++) {
        const candidate = passes[i];
        if (isGlassHudPass(candidate)) {
          pass = candidate;
          break;
        }
      }
      const nextDevice = pass?.device ?? findDeviceInPasses(passes) ?? options.device ?? null;
      const deviceChanged = nextDevice !== device;
      if (deviceChanged) {
        destroyTextures();
        device = nextDevice;
      }
      if (device && hostOffscreen && (deviceChanged || !hostGpuCtx)) {
        initHostOffscreen(device);
      }
      if (device && pendingUploads.size > 0) {
        const queued = [...pendingUploads.values()];
        pendingUploads.clear();
        for (let i = 0; i < queued.length; i++) {
          const item = queued[i];
          if (!item) continue;
          uploadWithDevice(device, item.ringKey, item.panelId, item.version, item.frame);
        }
      }
      applyPanels();
    },
  };
}
