// Main-thread 2D HTML-in-Canvas -> ImageBitmap bridge for `apps/web/src/glass-hud/**` (#6604).
// Renders sanitized visual mirrors of tracked `.aw-ui` HUD panels as direct `drawable` children of
// a hidden `<canvas content="drawable" layoutsubtree>`, paints via 2D `ctx.drawElementImage(...)`,
// snapshots via serialized non-overlapping `createImageBitmap(hostCanvas)`, and transfers
// `{ kind: 'bitmap', bitmap }` frames to `render-bridge.ts` (`copyExternalImageToTexture`).
import type { RingKey } from '@arcward/core';
import type { WorldScreenTransferFrame } from '@arcward/ui';
import type { TrackedHudPanel } from './panel-tracker.ts';
import type { GlassHudPortPayload } from './render-bridge.ts';

export const GLASS_HUD_MIRROR_ATTR = 'data-aw-glass-hud-mirror';

export interface Experimental2dHudContext extends CanvasRenderingContext2D {
  drawElementImage?: (
    element: Element,
    dx: number,
    dy: number,
    dw?: number,
    dh?: number,
  ) => unknown;
}

export interface GlassHud2dBitmapBridge {
  syncMirrors(panels: readonly TrackedHudPanel[], dirtyIds: ReadonlySet<string>): void;
  enqueuePanels(params: {
    readonly panels: readonly TrackedHudPanel[];
    readonly dirtyIds: Set<string>;
    readonly uploadedIds: ReadonlySet<string>;
    readonly ringKey: RingKey;
    readonly nextVersionFor: (panelId: string) => number;
  }): void;
  cancelPending(): void;
  dispose(): void;
}

interface CaptureJob {
  readonly panel: TrackedHudPanel;
  readonly ringKey: RingKey;
  readonly version: number;
}

const COPIED_STYLE_PROPS = [
  'color',
  'font',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'lineHeight',
  'letterSpacing',
  'padding',
  'border',
  'borderRadius',
  'display',
  'alignItems',
  'justifyContent',
  'gap',
  'flexDirection',
] as const;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function closeBitmapSafe(bitmap: ImageBitmap | null | undefined): void {
  try {
    bitmap?.close?.();
  } catch {
    // Ignore already-closed or transferred ImageBitmap.
  }
}

/** Safely acquires a 2D context supporting `drawElementImage`; returns `null` on transferred canvases. */
export function getHud2dDrawContext(
  canvas: HTMLCanvasElement | null | undefined,
): Experimental2dHudContext | null {
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  try {
    const ctx = canvas.getContext('2d') as Experimental2dHudContext | null;
    if (ctx && typeof ctx.drawElementImage === 'function' && typeof ctx.clearRect === 'function') {
      return ctx;
    }
  } catch {
    // Transferred OffscreenCanvas or WebGPU-bound canvas throws InvalidStateError.
  }
  return null;
}

function sanitizeMirrorNode(root: HTMLElement): void {
  const stripAttrs = (el: Element): void => {
    el.removeAttribute?.('id');
    el.removeAttribute?.('name');
    el.removeAttribute?.('for');
    el.removeAttribute?.('data-panel');
    el.removeAttribute?.('tabindex');
    el.removeAttribute?.('data-aw-glass-hud-composited');
    el.setAttribute?.('aria-hidden', 'true');
  };
  stripAttrs(root);
  if (typeof root.querySelectorAll === 'function') {
    const descendants = root.querySelectorAll('*');
    for (let i = 0; i < descendants.length; i++) {
      const child = descendants[i];
      if (child) stripAttrs(child);
    }
  }
}

function buildMirrorContent(doc: Document, panel: TrackedHudPanel): HTMLElement {
  const cssW = Math.max(1, Math.round(panel.cssRect.width || panel.rectPx.width));
  const cssH = Math.max(1, Math.round(panel.cssRect.height || panel.rectPx.height));
  let clone: HTMLElement;
  if (typeof panel.element.cloneNode === 'function') {
    clone = panel.element.cloneNode(true) as HTMLElement;
  } else {
    clone = doc.createElement('div');
    clone.className = panel.element.className;
    clone.textContent = panel.element.textContent ?? '';
  }
  sanitizeMirrorNode(clone);
  try {
    const cs = doc.defaultView?.getComputedStyle?.(panel.element) as
      | Record<string, string | undefined>
      | undefined;
    if (cs && clone.style) {
      const cloneStyle = clone.style as unknown as Record<string, string>;
      for (let i = 0; i < COPIED_STYLE_PROPS.length; i++) {
        const prop = COPIED_STYLE_PROPS[i];
        if (!prop) continue;
        const val = cs[prop];
        if (val) cloneStyle[prop] = val;
      }
    }
  } catch {
    // Ignore computed style access errors on detached mocks.
  }
  if (clone.style) {
    clone.style.position = 'relative';
    clone.style.left = 'auto';
    clone.style.top = 'auto';
    clone.style.right = 'auto';
    clone.style.bottom = 'auto';
    clone.style.margin = '0';
    clone.style.width = `${cssW}px`;
    clone.style.height = `${cssH}px`;
    clone.style.boxSizing = 'border-box';
    clone.style.background = 'transparent';
    clone.style.backdropFilter = 'none';
    clone.style.boxShadow = 'none';
  }
  return clone;
}

function replaceChildrenSafe(container: HTMLElement, child: HTMLElement): void {
  if (typeof container.replaceChildren === 'function') {
    container.replaceChildren(child);
    return;
  }
  const existing = (container as unknown as { children?: Array<{ remove?: () => void }> }).children;
  if (Array.isArray(existing)) {
    for (const node of [...existing]) node.remove?.();
  }
  if (typeof container.append === 'function') {
    container.append(child);
  } else {
    container.appendChild(child);
  }
}

export function createGlassHud2dBitmapBridge(params: {
  readonly doc: Document;
  readonly hostCanvas: HTMLCanvasElement;
  readonly renderPort: MessagePort;
  readonly onUploaded: (panelId: string, version: number) => void;
  readonly onError: (reason: string) => void;
}): GlassHud2dBitmapBridge {
  const { doc, hostCanvas, renderPort, onUploaded, onError } = params;
  const mirrors = new Map<string, HTMLElement>();
  const pendingJobs = new Map<string, CaptureJob>();
  const keepIdsScratch = new Set<string>();

  let disposed = false;
  let inFlight = false;
  let generation = 0;

  const ensureMirror = (panel: TrackedHudPanel, forceUpdate: boolean): HTMLElement => {
    let wrapper = mirrors.get(panel.id);
    const created = !wrapper;
    if (!wrapper) {
      wrapper = doc.createElement('div');
      wrapper.setAttribute?.('drawable', '');
      wrapper.setAttribute?.(GLASS_HUD_MIRROR_ATTR, panel.id);
      wrapper.setAttribute?.('aria-hidden', 'true');
      try {
        (wrapper as HTMLElement & { inert?: boolean }).inert = true;
      } catch {
        // Ignore read-only inert on minimal mocks.
      }
      if (typeof hostCanvas.append === 'function') {
        hostCanvas.append(wrapper);
      } else {
        hostCanvas.appendChild(wrapper);
      }
      mirrors.set(panel.id, wrapper);
    }
    if (created || forceUpdate) {
      const cssW = Math.max(1, Math.round(panel.cssRect.width || panel.rectPx.width));
      const cssH = Math.max(1, Math.round(panel.cssRect.height || panel.rectPx.height));
      if (wrapper.style) {
        wrapper.style.width = `${cssW}px`;
        wrapper.style.height = `${cssH}px`;
        wrapper.style.boxSizing = 'border-box';
        wrapper.style.overflow = 'hidden';
      }
      replaceChildrenSafe(wrapper, buildMirrorContent(doc, panel));
    }
    return wrapper;
  };

  const syncMirrors = (panels: readonly TrackedHudPanel[], dirtyIds: ReadonlySet<string>): void => {
    if (disposed) return;
    keepIdsScratch.clear();
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      if (!p) continue;
      keepIdsScratch.add(p.id);
      ensureMirror(p, dirtyIds.has(p.id));
    }
    for (const [id, el] of mirrors.entries()) {
      if (!keepIdsScratch.has(id)) {
        el.remove?.();
        mirrors.delete(id);
        pendingJobs.delete(id);
      }
    }
  };

  const cancelPending = (): void => {
    generation++;
    pendingJobs.clear();
  };

  const pumpQueue = (): void => {
    if (disposed || inFlight || pendingJobs.size === 0) return;
    const first = pendingJobs.entries().next();
    if (first.done) return;
    const [panelId, job] = first.value;
    pendingJobs.delete(panelId);

    const ctx = getHud2dDrawContext(hostCanvas);
    if (!ctx) {
      cancelPending();
      onError('missing-2d-drawElementImage');
      return;
    }
    if (typeof createImageBitmap !== 'function') {
      cancelPending();
      onError('missing-createImageBitmap');
      return;
    }

    const mirror = ensureMirror(job.panel, false);
    const cssW = Math.max(1, Math.round(job.panel.cssRect.width || job.panel.rectPx.width));
    const cssH = Math.max(1, Math.round(job.panel.cssRect.height || job.panel.rectPx.height));
    const w = Math.max(2, Math.round(job.panel.rectPx.width));
    const h = Math.max(2, Math.round(job.panel.rectPx.height));
    const t0 = nowMs();
    try {
      if (hostCanvas.style) {
        const wPx = `${cssW}px`;
        const hPx = `${cssH}px`;
        if (hostCanvas.style.width !== wPx) hostCanvas.style.width = wPx;
        if (hostCanvas.style.height !== hPx) hostCanvas.style.height = hPx;
      }
      if (hostCanvas.width !== w) hostCanvas.width = w;
      if (hostCanvas.height !== h) hostCanvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.drawElementImage?.(mirror, 0, 0, w, h);
    } catch {
      cancelPending();
      onError('drawElementImage-threw');
      return;
    }

    inFlight = true;
    const captureGen = generation;
    Promise.resolve(createImageBitmap(hostCanvas)).then(
      (bitmap) => {
        inFlight = false;
        if (disposed || captureGen !== generation) {
          closeBitmapSafe(bitmap);
          return;
        }
        if (!bitmap) {
          cancelPending();
          onError('createImageBitmap-null');
          return;
        }
        const frame: WorldScreenTransferFrame = {
          screenId: job.panel.id,
          version: job.version,
          widthPx: w,
          heightPx: h,
          captureMs: Math.max(0, nowMs() - t0),
          payload: { kind: 'bitmap', bitmap, apiVariant: '2d-draw-element-image' },
          transferables: [bitmap],
        };
        try {
          renderPort.postMessage(
            {
              type: 'uploadPanel',
              ringKey: job.ringKey,
              panelId: job.panel.id,
              version: job.version,
              frame,
            } satisfies GlassHudPortPayload,
            [bitmap],
          );
        } catch {
          closeBitmapSafe(bitmap);
          cancelPending();
          onError('renderPort-post-threw');
          return;
        }
        onUploaded(job.panel.id, job.version);
        pumpQueue();
      },
      () => {
        inFlight = false;
        if (!disposed && captureGen === generation) {
          cancelPending();
          onError('createImageBitmap-rejected');
        }
      },
    );
  };

  return {
    syncMirrors,
    enqueuePanels(req): void {
      if (disposed) return;
      syncMirrors(req.panels, req.dirtyIds);
      for (let i = 0; i < req.panels.length; i++) {
        const p = req.panels[i];
        if (!p || (!req.dirtyIds.has(p.id) && req.uploadedIds.has(p.id))) continue;
        req.dirtyIds.delete(p.id);
        pendingJobs.set(p.id, {
          panel: p,
          ringKey: req.ringKey,
          version: req.nextVersionFor(p.id),
        });
      }
      pumpQueue();
    },
    cancelPending,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      cancelPending();
      for (const el of mirrors.values()) {
        el.remove?.();
      }
      mirrors.clear();
    },
  };
}
