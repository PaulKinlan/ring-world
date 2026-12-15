// DOM style-suppression and HTML-in-Canvas texture capture host helpers for `controller.ts`
// (`#5378`, Design 66): ref-counted `<style>` injection, hidden `content="drawable"` worker host
// canvas creation, and direct/MessagePort panel frame capture.
import type { RingKey } from '@arcward/core';
import {
  drawSourceToWebGpuTexture,
  probeWorldScreenSupport,
  type WorldScreenSupportInfo,
  type WorldScreenTransferFrame,
} from '@arcward/ui';
import { getHud2dDrawContext } from './bitmap-bridge.ts';
import type { GlassHudAccessibilityPrefs, TrackedHudPanel } from './panel-tracker.ts';
import type {
  GlassHudBridgePanelDesc,
  GlassHudPassLike,
  GlassHudPassPanelInput,
  GlassHudPortPayload,
  GlassHudRenderPreferences,
} from './render-bridge.ts';

export const GLASS_HUD_STYLE_ATTR = 'data-aw-glass-hud-style';
export const GLASS_HUD_HTML_ACTIVE_ATTR = 'data-aw-glass-hud-active';
export const GLASS_HUD_PANEL_COMPOSITED_ATTR = 'data-aw-glass-hud-composited';

const GPU_TEX_USAGE_COPY_DST = 0x02;
const GPU_TEX_USAGE_TEXTURE_BINDING = 0x04;
const GPU_TEX_USAGE_RENDER_ATTACHMENT = 0x10;
const DIRECT_TEX_USAGE =
  GPU_TEX_USAGE_TEXTURE_BINDING | GPU_TEX_USAGE_COPY_DST | GPU_TEX_USAGE_RENDER_ATTACHMENT;

/**
 * Suppresses duplicate CSS backdrop blur/backing paint ONLY while WebGPU GlassHudPass compositing
 * is active (`html[data-aw-glass-hud-active="true"]`). Uses selector specificity (no `!important`
 * per #5106/#6208 UI-hygiene rules) and automatically restores plain DOM styling on Clean View or
 * `forced-colors: active`.
 */
export const GLASS_HUD_CSS = `
html.aw-clean canvas[data-aw-glass-hud-host="true"],
body.aw-clean canvas[data-aw-glass-hud-host="true"],
.aw-clean canvas[data-aw-glass-hud-host="true"],
body:has(.aw-ui.aw-clean) canvas[data-aw-glass-hud-host="true"] {
  display: none;
}
html[data-aw-glass-hud-active="true"]:not(.aw-clean):not(.aw-hud-hidden):not(.aw-photo-mode) .aw-ui .aw-panel[data-aw-glass-hud-composited="true"],
html[data-aw-glass-hud-active="true"]:not(.aw-clean):not(.aw-hud-hidden):not(.aw-photo-mode) .aw-ui .aw-pill[data-aw-glass-hud-composited="true"],
html[data-aw-glass-hud-active="true"]:not(.aw-clean):not(.aw-hud-hidden):not(.aw-photo-mode) [data-aw-glass-hud-composited="true"] {
  background: transparent;
  backdrop-filter: none;
  box-shadow: none;
}
@media (forced-colors: active) {
  html[data-aw-glass-hud-active="true"] [data-aw-glass-hud-composited="true"] {
    background: Canvas;
    backdrop-filter: none;
  }
}
`;

export interface ExperimentalHudCanvas extends HTMLCanvasElement {
  requestPaint?: () => void;
  captureElementImage?: (el: Element) => (Transferable & { close?: () => void }) | null;
}

export interface DirectTextureEntry {
  texture: GPUTexture;
  widthPx: number;
  heightPx: number;
  version: number;
}

export function acquireGlassHudStyle(doc: Document): () => void {
  const head = doc.head ?? doc.documentElement;
  if (!head || typeof doc.createElement !== 'function') return () => {};
  const existing = doc.querySelector?.(`style[${GLASS_HUD_STYLE_ATTR}]`) as HTMLStyleElement | null;
  if (existing) {
    const count = Number(existing.getAttribute(GLASS_HUD_STYLE_ATTR) || '1');
    existing.setAttribute(GLASS_HUD_STYLE_ATTR, String(count + 1));
    return () => {
      const next = Number(existing.getAttribute(GLASS_HUD_STYLE_ATTR) || '1') - 1;
      if (next <= 0) existing.remove();
      else existing.setAttribute(GLASS_HUD_STYLE_ATTR, String(next));
    };
  }
  const style = doc.createElement('style');
  style.setAttribute(GLASS_HUD_STYLE_ATTR, '1');
  style.textContent = GLASS_HUD_CSS;
  if (typeof head.append === 'function') {
    head.append(style);
  } else {
    head.appendChild(style);
  }
  return () => {
    const next = Number(style.getAttribute(GLASS_HUD_STYLE_ATTR) || '1') - 1;
    if (next <= 0) style.remove();
    else style.setAttribute(GLASS_HUD_STYLE_ATTR, String(next));
  };
}

export function createWorkerHostCanvas(
  doc: Document,
  renderPort: MessagePort | null | undefined,
): { readonly canvas: HTMLCanvasElement; dispose(): void } | null {
  if (!renderPort || typeof doc.createElement !== 'function') return null;
  try {
    const host = doc.createElement('canvas');
    host.width = 512;
    host.height = 384;
    host.setAttribute('content', 'drawable');
    host.setAttribute('layoutsubtree', '');
    host.setAttribute('data-aw-glass-hud-host', 'true');
    host.setAttribute('aria-hidden', 'true');
    host.tabIndex = -1;
    host.style.cssText =
      'position:fixed;left:0;top:0;width:512px;height:384px;opacity:0;pointer-events:none';
    const support = probeWorldScreenSupport(host);
    if (!support.supported || !support.workerCapable) return null;

    if (support.route === '2d-bitmap-bridge') {
      if (!getHud2dDrawContext(host)) return null;
      (doc.body ?? doc.documentElement)?.appendChild(host);
      return {
        canvas: host,
        dispose() {
          host.remove();
        },
      };
    }

    if (typeof host.transferControlToOffscreen !== 'function') return null;
    (doc.body ?? doc.documentElement)?.appendChild(host);
    const offscreen = host.transferControlToOffscreen();
    renderPort.postMessage({ type: 'initHostCanvas', offscreen } satisfies GlassHudPortPayload, [
      offscreen,
    ]);
    return {
      canvas: host,
      dispose() {
        host.remove();
      },
    };
  } catch {
    return null;
  }
}

export function capturePanelToPort(
  expCanvas: ExperimentalHudCanvas | null,
  renderPort: MessagePort,
  support: WorldScreenSupportInfo,
  ringKey: RingKey,
  panel: TrackedHudPanel,
  version: number,
): string | null {
  if (typeof expCanvas?.captureElementImage !== 'function') {
    return 'missing-captureElementImage';
  }
  let img: (Transferable & { close?: () => void }) | null = null;
  try {
    img = expCanvas.captureElementImage(panel.element);
  } catch {
    return 'captureElementImage-threw';
  }
  if (!img) return 'captureElementImage-null';

  const variant =
    support.apiVariant === 'chrome-150-copy' || support.apiVariant === 'chrome-legacy-copy'
      ? support.apiVariant
      : 'chrome-155-draw';
  const w = Math.max(2, panel.rectPx.width);
  const h = Math.max(2, panel.rectPx.height);
  const frame: WorldScreenTransferFrame = {
    screenId: panel.id,
    version,
    widthPx: w,
    heightPx: h,
    captureMs: 0,
    payload: { kind: 'element-image', image: img, apiVariant: variant },
    transferables: [img],
  };
  try {
    renderPort.postMessage(
      {
        type: 'uploadPanel',
        ringKey,
        panelId: panel.id,
        version,
        frame,
      } satisfies GlassHudPortPayload,
      [img],
    );
    return null;
  } catch {
    img.close?.();
    return 'renderPort-post-threw';
  }
}

export function uploadPanelDirectGpu(
  device: GPUDevice,
  directTextures: Map<string, DirectTextureEntry>,
  panel: TrackedHudPanel,
  version: number,
): string | null {
  const w = Math.max(2, panel.rectPx.width);
  const h = Math.max(2, panel.rectPx.height);
  let entry = directTextures.get(panel.id);
  if (!entry || entry.widthPx !== w || entry.heightPx !== h) {
    try {
      entry?.texture.destroy();
    } catch {
      // Ignore already-destroyed GPU texture.
    }
    let texture: GPUTexture;
    try {
      texture = device.createTexture({
        label: `glass-hud:${panel.id}`,
        size: { width: w, height: h },
        format: 'rgba8unorm',
        usage: DIRECT_TEX_USAGE,
      });
    } catch {
      directTextures.delete(panel.id);
      return 'texture-allocation-failed';
    }
    entry = { texture, widthPx: w, heightPx: h, version };
    directTextures.set(panel.id, entry);
  }
  try {
    const drew = drawSourceToWebGpuTexture(device.queue, panel.element, entry.texture, w, h);
    if (!drew) return 'drawSourceToWebGpuTexture-false';
    entry.version = version;
    return null;
  } catch {
    return 'drawSourceToWebGpuTexture-threw';
  }
}

export function syncDirectPassPanels(
  directPass: GlassHudPassLike,
  directTextures: ReadonlyMap<string, DirectTextureEntry>,
  descs: readonly GlassHudBridgePanelDesc[],
  prefs: GlassHudRenderPreferences,
  active: boolean,
): void {
  directPass.setActive?.(active && prefs.forcedColors !== true);
  if (typeof prefs.reducedMotion === 'boolean') directPass.setReducedMotion?.(prefs.reducedMotion);
  if (typeof prefs.highContrast === 'boolean') directPass.setHighContrast?.(prefs.highContrast);
  if (!active || prefs.forcedColors === true || descs.length === 0) {
    directPass.setPanels([]);
    return;
  }
  const directInputs: GlassHudPassPanelInput[] = [];
  for (let i = 0; i < descs.length; i++) {
    const d = descs[i];
    if (!d) continue;
    const texEntry = directTextures.get(d.id);
    if (!texEntry) continue;
    directInputs.push({
      id: d.id,
      rectPx: d.rectPx,
      texture: texEntry.texture,
      version: d.version,
      cornerRadiusPx: d.cornerRadiusPx,
      opacity: d.opacity,
      visorCurvature: d.visorCurvature,
      premultipliedAlpha: true,
    });
  }
  directPass.setPanels(directInputs);
}

export function destroyDirectTextures(directTextures: Map<string, DirectTextureEntry>): void {
  for (const entry of directTextures.values()) {
    try {
      entry.texture.destroy();
    } catch {
      // Ignore lost-device cleanup errors.
    }
  }
  directTextures.clear();
}

export function createDomSuppressionSync(doc: Document) {
  const compositedEls = new Set<HTMLElement>();
  const keepElsScratch = new Set<HTMLElement>();
  let htmlActiveFlag = false;

  return (
    compositingActive: boolean,
    panels: readonly TrackedHudPanel[],
    uploadedIds: ReadonlySet<string>,
  ): void => {
    if (!compositingActive && !htmlActiveFlag && compositedEls.size === 0) return;
    const html = doc.documentElement;
    if (html) {
      if (compositingActive && !htmlActiveFlag) {
        html.setAttribute?.(GLASS_HUD_HTML_ACTIVE_ATTR, 'true');
        htmlActiveFlag = true;
      } else if (!compositingActive && htmlActiveFlag) {
        html.removeAttribute?.(GLASS_HUD_HTML_ACTIVE_ATTR);
        htmlActiveFlag = false;
      }
    }
    if (!compositingActive) {
      for (const el of compositedEls) {
        el.removeAttribute?.(GLASS_HUD_PANEL_COMPOSITED_ATTR);
      }
      compositedEls.clear();
      return;
    }
    keepElsScratch.clear();
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      if (!p || !uploadedIds.has(p.id)) continue;
      keepElsScratch.add(p.element);
      if (!compositedEls.has(p.element)) {
        p.element.setAttribute?.(GLASS_HUD_PANEL_COMPOSITED_ATTR, 'true');
        compositedEls.add(p.element);
      }
    }
    for (const el of compositedEls) {
      if (!keepElsScratch.has(el)) {
        el.removeAttribute?.(GLASS_HUD_PANEL_COMPOSITED_ATTR);
        compositedEls.delete(el);
      }
    }
  };
}

export function observePanelContent(
  doc: Document,
  rootOpt: ParentNode | null | undefined,
  getPanels: () => readonly TrackedHudPanel[],
  onPanelDirty: (panelId: string) => void,
): MutationObserver | null {
  if (typeof MutationObserver !== 'function') return null;
  const rootTarget =
    rootOpt ??
    (doc.querySelector?.('.aw-ui') as ParentNode | null) ??
    doc.body ??
    doc.documentElement;
  if (!rootTarget) return null;
  const obs = new MutationObserver((records) => {
    const panels = getPanels();
    for (let r = 0; r < records.length; r++) {
      const rec = records[r];
      if (!rec) continue;
      if (rec.type === 'attributes' && rec.attributeName?.startsWith('data-aw-glass-hud')) {
        continue;
      }
      const target = rec.target as Node | null;
      for (let i = 0; i < panels.length; i++) {
        const p = panels[i];
        if (!p) continue;
        if (p.element === target || p.element.contains?.(target)) {
          onPanelDirty(p.id);
        }
      }
    }
  });
  obs.observe(rootTarget, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
  });
  return obs;
}

export function pushGlassHudDescriptors(params: {
  readonly panels: readonly TrackedHudPanel[];
  readonly prefs: GlassHudAccessibilityPrefs;
  readonly active: boolean;
  readonly ringKey: RingKey;
  readonly panelVersions: ReadonlyMap<string, number>;
  readonly lastKey: string;
  readonly renderPort?: MessagePort | null;
  readonly directPass?: GlassHudPassLike | null;
  readonly directTextures: ReadonlyMap<string, DirectTextureEntry>;
}): string {
  const descs: GlassHudBridgePanelDesc[] = [];
  let sig = `${params.active ? 1 : 0}|${params.prefs.reducedMotion ? 1 : 0}|${params.prefs.highContrast ? 1 : 0}|${params.prefs.forcedColors ? 1 : 0}|${params.ringKey}`;
  if (params.active) {
    for (let i = 0; i < params.panels.length; i++) {
      const p = params.panels[i];
      if (!p) continue;
      const ver = params.panelVersions.get(p.id) ?? 0;
      descs.push({
        id: p.id,
        rectPx: p.rectPx,
        cornerRadiusPx: p.cornerRadiusPx,
        opacity: p.opacity,
        visorCurvature: p.visorCurvature,
        version: ver,
      });
      sig += `;${p.id}:${p.rectPx.x},${p.rectPx.y},${p.rectPx.width},${p.rectPx.height},${p.cornerRadiusPx},${p.opacity.toFixed(2)},${p.visorCurvature},${ver}`;
    }
  }
  if (sig === params.lastKey) return sig;

  const renderPrefs: GlassHudRenderPreferences = {
    active: params.active,
    reducedMotion: params.prefs.reducedMotion,
    highContrast: params.prefs.highContrast,
    forcedColors: params.prefs.forcedColors,
  };

  if (params.renderPort) {
    try {
      params.renderPort.postMessage({
        type: 'setPanels',
        ringKey: params.ringKey,
        panels: descs,
        preferences: renderPrefs,
      } satisfies GlassHudPortPayload);
    } catch {
      // Ignore closed MessagePort errors.
    }
  }
  if (params.directPass) {
    syncDirectPassPanels(
      params.directPass,
      params.directTextures,
      descs,
      renderPrefs,
      params.active,
    );
  }
  return sig;
}

export function toUnsupportedSupportInfo(reason: string): WorldScreenSupportInfo {
  return {
    supported: false,
    apiVariant: 'none',
    workerCapable: false,
    route: 'panel-fallback',
    reason,
  };
}

export function createIdleNoDocState() {
  const prefs: GlassHudAccessibilityPrefs = {
    reducedMotion: false,
    highContrast: false,
    forcedColors: false,
  };
  const snapshot = {
    panels: [] as readonly TrackedHudPanel[],
    cleanView: false,
    prefs,
    viewportCssWidth: 0,
    viewportCssHeight: 0,
    dpr: 1,
    changed: false,
  };
  const state = {
    mode: 'dom-fallback' as const,
    fallbackReason: 'no-canvas' as const,
    compositingActive: false,
    support: toUnsupportedSupportInfo('no-canvas'),
    trackedPanelCount: 0,
    uploadedPanelCount: 0,
    cleanView: false,
    prefs,
    paintRequests: 0,
    paintEvents: 0,
    uploadsCompleted: 0,
  };
  return { state, snapshot };
}

export function resolveSurfaceSupport(params: {
  readonly doc: Document;
  readonly canvas?: HTMLCanvasElement | null;
  readonly surfaceCanvas?: HTMLCanvasElement | null;
  readonly renderPort?: MessagePort | null;
  readonly forcedUnsupported?: boolean;
}): {
  readonly surfaceCanvas: HTMLCanvasElement | null;
  readonly support: WorldScreenSupportInfo;
  readonly workerHost: { readonly canvas: HTMLCanvasElement; dispose(): void } | null;
} {
  if (params.forcedUnsupported) {
    return {
      surfaceCanvas: params.surfaceCanvas ?? params.canvas ?? null,
      support: toUnsupportedSupportInfo('forced-unsupported'),
      workerHost: null,
    };
  }
  if (params.surfaceCanvas !== undefined) {
    return {
      surfaceCanvas: params.surfaceCanvas,
      support: probeWorldScreenSupport(params.surfaceCanvas),
      workerHost: null,
    };
  }
  const baseCanvas =
    params.canvas !== undefined
      ? params.canvas
      : ((params.doc.querySelector?.('canvas[content="drawable"], canvas[layoutsubtree]') ??
          params.doc.querySelector?.('canvas') ??
          null) as HTMLCanvasElement | null);
  const baseProbe = probeWorldScreenSupport(baseCanvas);
  const baseUsable =
    baseProbe.supported &&
    (baseProbe.route !== '2d-bitmap-bridge' || getHud2dDrawContext(baseCanvas) !== null);
  if (baseUsable) {
    return { surfaceCanvas: baseCanvas, support: baseProbe, workerHost: null };
  }
  const workerHost = createWorkerHostCanvas(params.doc, params.renderPort);
  if (workerHost) {
    return {
      surfaceCanvas: workerHost.canvas,
      support: probeWorldScreenSupport(workerHost.canvas),
      workerHost,
    };
  }
  return {
    surfaceCanvas: baseCanvas,
    support: baseProbe.supported
      ? toUnsupportedSupportInfo('missing-texture-upload-api')
      : baseProbe,
    workerHost: null,
  };
}
