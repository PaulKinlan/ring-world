// Node unit tests for `web-world-screen-atlas` pose, `@arcward/render` hit test, flag, and Render Worker bridge (#4899).
import { deltaPosS, PROTOCOL_VERSION, type RenderPass, type WorkerScope } from '@arcward/core';
import {
  hitWorldScreen,
  type WorldScreenInput,
  type WorldScreensPass,
  worldScreenRayFromView,
} from '@arcward/render';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import type { WorldScreenTransferFrame } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../../app.ts';
import flag, { WORLD_SCREENS_FLAG } from '../../flags/web-world-screen-atlas.ts';
import { resolveBridgePathForPortMessage } from '../../workers/render-bridges-lazy.ts';
import { attachWorldScreens } from '../boot.ts';
import {
  attachWorldScreensRenderBridge,
  isWorldScreensPortMessage,
  WORLD_SCREENS_BRIDGE_PASS_NAME,
  type WorldScreensPortPayload,
} from '../render-bridge.ts';
import {
  ATLAS_TABLET_HEIGHT_M,
  ATLAS_TABLET_WIDTH_M,
  basisFromCameraLook,
  buildScreenRay,
  computeAtlasTabletPose,
  smoothstep01,
} from './pose.ts';

const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;

describe('web-world-screen-atlas Node math, flag, & render-bridge (#4899)', () => {
  it('graduates ?flags=world-screens into core world-objects defaults under task web-world-screen-atlas (#5378)', () => {
    expect(WORLD_SCREENS_FLAG).toBe('world-screens');
    expect(flag.name).toBe('world-screens');
    expect(flag.task).toBe('web-world-screen-atlas');
    expect(flag.stage).toBe('core');
    expect(flag.defaults).toEqual({ group: 'world-objects', order: 5 });
    expect(flag.defaultEnabled).toBeUndefined();
  });

  it('builds orthonormal camera basis matching +s/+u/+h and interpolates raise pose across wrap seams', () => {
    const fwdBasis = basisFromCameraLook([0, 0]);
    expect(fwdBasis.forward[0]).toBeCloseTo(1, 6);
    expect(fwdBasis.right[1]).toBeCloseTo(1, 6);
    expect(fwdBasis.up[2]).toBeCloseTo(1, 6);

    const pos = { ts0: Math.floor(spec.circumferenceM / 64) - 1, s: 63.95, u: 10, h: 15 };
    const lowered = computeAtlasTabletPose(spec, pos, [0, 0], 0);
    const raised = computeAtlasTabletPose(spec, pos, [0, 0], 1);

    expect(lowered.progress).toBe(0);
    expect(raised.progress).toBe(1);
    expect(smoothstep01(0.5)).toBeCloseTo(0.5, 6);
    expect(deltaPosS(pos, raised.pos, spec.circumferenceM)).toBeGreaterThan(
      deltaPosS(pos, lowered.pos, spec.circumferenceM),
    );
    expect(raised.pos.h).toBeGreaterThan(lowered.pos.h);
    expect(raised.yawRad).toBeCloseTo(Math.PI, 6);
  });

  it('intersects camera-space rays using @arcward/render hitWorldScreen and returns null when lowered to 0 screens', () => {
    const pos = { ts0: 10, s: 12, u: -4, h: 20 };
    const look: readonly [number, number] = [0.7, 0.25];
    const pose = computeAtlasTabletPose(spec, pos, look, 1);

    const screens: readonly WorldScreenInput[] = [
      {
        id: 'atlas',
        pose: { pos: pose.pos, yawRad: pose.yawRad, pitchRad: pose.pitchRad },
        sizeM: [ATLAS_TABLET_WIDTH_M, ATLAS_TABLET_HEIGHT_M],
        texture: null as unknown as GPUTexture,
        version: 1,
      },
    ];

    const hitCenter = hitWorldScreen(
      spec,
      buildScreenRay(400, 355, { left: 0, top: 0, width: 800, height: 600 }, pos, look, 80),
      screens,
    );
    expect(hitCenter).not.toBeNull();
    expect(hitCenter?.id).toBe('atlas');
    expect(hitCenter?.u ?? -1).toBeGreaterThan(0.15);
    expect(hitCenter?.u ?? 2).toBeLessThan(0.85);
    expect(hitCenter?.v ?? -1).toBeGreaterThan(0.15);
    expect(hitCenter?.v ?? 2).toBeLessThan(0.85);

    const viewRay = worldScreenRayFromView(pos, look[0], look[1]);
    expect(viewRay.origin).toBe(pos);

    const hitCorner = hitWorldScreen(
      spec,
      buildScreenRay(20, 20, { left: 0, top: 0, width: 800, height: 600 }, pos, look, 80),
      screens,
    );
    expect(hitCorner).toBeNull();

    // Lowered -> zero screens -> null.
    expect(
      hitWorldScreen(
        spec,
        buildScreenRay(400, 355, { left: 0, top: 0, width: 800, height: 600 }, pos, look, 80),
        [],
      ),
    ).toBeNull();
  });

  it('discovers world-screens render-bridge lazily and drives WorldScreensPass cleanly across init, upload, pose, ring swap, and clear', () => {
    const ch = new MessageChannel();
    expect(isWorldScreensPortMessage({ __arcwardWorldScreensPort: true, port: ch.port2 })).toBe(
      true,
    );
    expect(
      isWorldScreensPortMessage(Object.create({ __arcwardWorldScreensPort: true, port: ch.port2 })),
    ).toBe(false);
    expect(
      resolveBridgePathForPortMessage(
        { __arcwardWorldScreensPort: true, port: ch.port2 },
        { '../world-screens/render-bridge.ts': async () => ({}) },
      ),
    ).toBe('../world-screens/render-bridge.ts');
    ch.port1.close();
    ch.port2.close();

    const scopeListeners: Array<(ev: MessageEvent) => void> = [];
    const scope = {
      addEventListener(type: string, fn: unknown) {
        if (type === 'message' && typeof fn === 'function') {
          scopeListeners.push(fn as (ev: MessageEvent) => void);
        }
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>;
    const hooks = attachWorldScreensRenderBridge(scope);

    const destroyed = vi.fn();
    const drawElementImageToTexture = vi.fn();
    const createTexture = vi.fn(() => ({ destroy: destroyed }));
    const fakeDevice = {
      createTexture,
      queue: { drawElementImageToTexture },
    } as unknown as GPUDevice;

    const setScreens = vi.fn();
    const fakePass = {
      name: WORLD_SCREENS_BRIDGE_PASS_NAME,
      device: fakeDevice,
      setScreens,
    } as unknown as RenderPass & WorldScreensPass;

    hooks.onInit?.({ v: PROTOCOL_VERSION, type: 'init' } as never);
    hooks.onPasses?.([fakePass], spec);

    const portListeners: Array<(ev: MessageEvent<WorldScreensPortPayload>) => void> = [];
    const mockPort = {
      addEventListener(type: string, fn: (ev: MessageEvent<WorldScreensPortPayload>) => void) {
        if (type === 'message') portListeners.push(fn);
      },
      start: vi.fn(),
    } as unknown as MessagePort;
    const dispatchPort = (data: WorldScreensPortPayload) => {
      for (const fn of portListeners) fn(new MessageEvent('message', { data }));
    };

    for (const fn of scopeListeners) {
      fn(
        new MessageEvent('message', { data: { __arcwardWorldScreensPort: true, port: mockPort } }),
      );
    }

    const rk = ringKey(spec);
    const configure = vi.fn();
    const getContext = vi.fn(() => ({ configure }));
    const closeImg = vi.fn();
    const frame: WorldScreenTransferFrame = {
      screenId: 'atlas',
      version: 3,
      widthPx: 512,
      heightPx: 384,
      captureMs: 0.1,
      payload: {
        kind: 'element-image',
        image: { close: closeImg } as unknown as Transferable,
        apiVariant: 'chrome-155-draw',
      },
      transferables: [],
    };

    dispatchPort({
      type: 'initHostCanvas',
      offscreen: { getContext } as unknown as OffscreenCanvas,
    });
    dispatchPort({ type: 'uploadFrame', ringKey: rk, frame });
    const showAtlas = (): void =>
      dispatchPort({
        type: 'setScreens',
        ringKey: rk,
        screens: [
          {
            id: 'atlas',
            pose: { pos: { ts0: 0, s: 1, u: 0, h: 10 }, yawRad: Math.PI, pitchRad: 0.1 },
            sizeM: [ATLAS_TABLET_WIDTH_M, ATLAS_TABLET_HEIGHT_M],
          },
        ],
      });
    showAtlas();

    expect(getContext).toHaveBeenCalledWith('webgpu');
    expect(configure).toHaveBeenCalledWith({
      device: fakeDevice,
      format: 'bgra8unorm',
      alphaMode: 'premultiplied',
    });
    expect(drawElementImageToTexture).toHaveBeenCalledTimes(1);
    expect(closeImg).toHaveBeenCalledTimes(1);
    expect(setScreens.mock.calls.at(-1)?.[0]).toHaveLength(1);

    const original = setScreens.mock.calls.at(-1)?.[0][0].texture;
    const failCopy = () => {
      throw new Error('image copy failed');
    };
    drawElementImageToTexture.mockImplementationOnce(failCopy);
    dispatchPort({ type: 'uploadFrame', ringKey: rk, frame: { ...frame, version: 4 } });
    showAtlas();
    expect(setScreens.mock.calls.at(-1)?.[0]).toMatchObject([{ texture: original, version: 3 }]);
    expect(destroyed).not.toHaveBeenCalled();
    expect(closeImg).toHaveBeenCalledTimes(2);

    const resized = { ...frame, widthPx: 1024, version: 5 };
    drawElementImageToTexture.mockImplementationOnce(failCopy);
    dispatchPort({ type: 'uploadFrame', ringKey: rk, frame: resized });
    expect(setScreens.mock.calls.at(-1)?.[0]).toEqual([]);
    showAtlas();
    expect(setScreens.mock.calls.at(-1)?.[0]).toEqual([]);
    expect(destroyed).toHaveBeenCalledTimes(2);
    expect(closeImg).toHaveBeenCalledTimes(3);

    dispatchPort({ type: 'uploadFrame', ringKey: rk, frame: resized });
    expect(fakeDevice.createTexture).toHaveBeenCalledTimes(3);
    expect(setScreens.mock.calls.at(-1)?.[0]).toMatchObject([{ version: 5 }]);

    // Failed resize: drop the destroyed texture from both the pass and the cache.
    createTexture.mockImplementationOnce(() => {
      throw new Error('texture allocation failed');
    });
    dispatchPort({ type: 'uploadFrame', ringKey: rk, frame });
    expect(destroyed).toHaveBeenCalledTimes(3);
    expect(closeImg).toHaveBeenCalledTimes(5);
    expect(drawElementImageToTexture).toHaveBeenCalledTimes(4);
    expect(setScreens.mock.calls.at(-1)?.[0]).toEqual([]);

    // Returning to the last successful size must allocate a fresh texture.
    dispatchPort({ type: 'uploadFrame', ringKey: rk, frame: resized });
    expect(createTexture).toHaveBeenCalledTimes(5);
    expect(closeImg).toHaveBeenCalledTimes(6);
    expect(drawElementImageToTexture).toHaveBeenCalledTimes(5);
    expect(setScreens.mock.calls.at(-1)?.[0][0].texture).toBe(createTexture.mock.results[4]?.value);

    // Switching ring clears active screens (`0` draws).
    const otherSpec = ringSpecFromName('ember-reach', { ringClass: 'ringlet' }).spec;
    hooks.onRing?.(otherSpec);
    expect(setScreens.mock.calls.at(-1)?.[0]).toEqual([]);

    dispatchPort({ type: 'clear' });
    expect(destroyed).toHaveBeenCalledTimes(4);
  });

  it('defers style injection, transit scan, and closed-atlas binding when attachWorldScreens uses deferHeavyInit (#6239)', async () => {
    const appendedHead: unknown[] = [];
    const atlasAttrs = new Map<string, string>();
    const atlasEl = {
      tagName: 'DIALOG',
      open: false,
      style: {},
      parentNode: null,
      nextSibling: null,
      setAttribute: (k: string, v: string) => atlasAttrs.set(k, String(v)),
      getAttribute: (k: string) => atlasAttrs.get(k) ?? null,
      hasAttribute: (k: string) => atlasAttrs.has(k),
      removeAttribute: (k: string) => atlasAttrs.delete(k),
      addEventListener: () => {},
      removeEventListener: () => {},
      remove: () => {},
      contains: () => false,
    } as unknown as HTMLElement;
    const fakeDoc = {
      head: {
        appendChild: (node: unknown) => {
          appendedHead.push(node);
          return node;
        },
      },
      body: { appendChild: () => {} },
      documentElement: { classList: { contains: () => false }, appendChild: () => {} },
      defaultView: null,
      querySelector: () => null,
      createElement: () => {
        const attrs = new Map<string, string>();
        return {
          style: {},
          setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
          getAttribute: (k: string) => attrs.get(k) ?? null,
          hasAttribute: (k: string) => attrs.has(k),
          removeAttribute: (k: string) => attrs.delete(k),
          remove: () => {},
        };
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as Document;

    const fakeApp = {
      spec,
      fovDeg: 80,
      flags: ['transit', 'world-screens'],
      readLiveView: () => ({ pos: { ts0: 0, s: 10, u: 0, h: 12 }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 12 },
        look: [0, 0] as const,
        timeS: 0,
      }),
      onRingChange: () => () => {},
      exitPointerLock: () => {},
    } as unknown as Pick<
      App,
      'spec' | 'fovDeg' | 'readLiveView' | 'readCurrentView' | 'onRingChange' | 'exitPointerLock'
    > & { readonly flags?: readonly string[] };

    const pendingYields: Array<() => void> = [];
    const idleJobs: Array<() => void> = [];
    const boot = attachWorldScreens(fakeApp, {
      doc: fakeDoc,
      canvas: null,
      atlasElement: atlasEl,
      forcedUnsupported: true,
      deferHeavyInit: true,
      yieldFn: () =>
        new Promise<void>((resolve) => {
          pendingYields.push(resolve);
        }),
      scheduleIdle: (work) => {
        idleJobs.push(work);
        return () => {
          const i = idleJobs.indexOf(work);
          if (i >= 0) idleJobs.splice(i, 1);
        };
      },
    });

    // Synchronously at attach: 0 styles, 0 cockpit/transit/atlas controllers.
    expect(appendedHead).toHaveLength(0);
    expect(boot.getCockpitController()).toBeNull();
    expect(boot.getTransitBoardController()).toBeNull();
    expect(boot.getController()).toBeNull();
    expect(pendingYields).toHaveLength(1);

    // Slice 1: inline style + cockpit controller attach cleanly.
    pendingYields.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(appendedHead).toHaveLength(1);
    expect(boot.getCockpitController()).not.toBeNull();
    expect(boot.getTransitBoardController()).toBeNull();
    expect(pendingYields).toHaveLength(1);

    // Slice 2: transit controller starts, while closed atlas remains deferred to idle/open.
    pendingYields.shift()?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(boot.getTransitBoardController()).not.toBeNull();
    expect(boot.getController()).toBeNull();
    expect(idleJobs).toHaveLength(1);

    // Idle bind attaches atlas controller cleanly.
    idleJobs.shift()?.();
    expect(boot.getController()).not.toBeNull();
    boot.stop();
  });

  it('uses a non-transferred 2D host canvas for Chrome 2d-bitmap-bridge in attachWorldScreens and cleans up on stop (#6604)', async () => {
    const origGpuQueue = (globalThis as { GPUQueue?: unknown }).GPUQueue;
    const origCtx2d = (globalThis as { CanvasRenderingContext2D?: unknown })
      .CanvasRenderingContext2D;
    const origCreateImageBitmap = (globalThis as { createImageBitmap?: unknown }).createImageBitmap;

    const drawElementImage = vi.fn();
    const clearRect = vi.fn();
    const transferControlToOffscreen = vi.fn(() => {
      throw new Error('must not transfer 2d-bitmap-bridge host to offscreen');
    });
    const fakeBitmapClose = vi.fn();
    const fakeCreateImageBitmap = vi.fn(async () => ({
      width: 512,
      height: 384,
      close: fakeBitmapClose,
    }));

    (globalThis as { GPUQueue?: unknown }).GPUQueue = {
      prototype: { copyElementImageToTexture: vi.fn() },
    };
    (globalThis as { CanvasRenderingContext2D?: unknown }).CanvasRenderingContext2D = {
      prototype: { drawElementImage },
    };
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = fakeCreateImageBitmap;

    try {
      const bodyChildren: Array<{ remove?: () => void; tagName?: string }> = [];
      const createdCanvases: Array<{
        attrs: Map<string, string>;
        listeners: Map<string, Set<(ev: unknown) => void>>;
        removed: boolean;
      }> = [];

      const makeNode = (tag: string) => {
        const attrs = new Map<string, string>();
        const listeners = new Map<string, Set<(ev: unknown) => void>>();
        const children: unknown[] = [];
        const node = {
          tagName: tag.toUpperCase(),
          style: {} as Record<string, string>,
          width: 300,
          height: 150,
          tabIndex: -1,
          className: '',
          parentNode: null as unknown,
          nextSibling: null,
          ownerDocument: null as unknown,
          layoutSubtree: tag.toLowerCase() === 'canvas',
          requestPaint: vi.fn(),
          transferControlToOffscreen,
          getContext: (kind: string) =>
            tag.toLowerCase() === 'canvas' && kind === '2d'
              ? { clearRect, drawElementImage }
              : null,
          setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
          getAttribute: (k: string) => attrs.get(k) ?? null,
          hasAttribute: (k: string) => attrs.has(k),
          removeAttribute: (k: string) => attrs.delete(k),
          append: (...els: unknown[]) => {
            for (const el of els) {
              if (el && typeof el === 'object') (el as { parentNode: unknown }).parentNode = node;
              children.push(el);
            }
          },
          appendChild: (el: unknown) => {
            if (el && typeof el === 'object') (el as { parentNode: unknown }).parentNode = node;
            children.push(el);
            return el;
          },
          addEventListener: (type: string, fn: (ev: unknown) => void) => {
            let set = listeners.get(type);
            if (!set) {
              set = new Set();
              listeners.set(type, set);
            }
            set.add(fn);
          },
          removeEventListener: (type: string, fn: (ev: unknown) => void) => {
            listeners.get(type)?.delete(fn);
          },
          dispatchEvent: (ev: { type: string }) => {
            for (const fn of listeners.get(ev.type) ?? []) fn(ev);
          },
          remove: () => {
            const idx = bodyChildren.indexOf(node);
            if (idx >= 0) bodyChildren.splice(idx, 1);
            const rec = createdCanvases.find((c) => c.attrs === attrs);
            if (rec) rec.removed = true;
          },
          contains: () => false,
          querySelector: () => null,
        };
        if (tag.toLowerCase() === 'canvas') {
          createdCanvases.push({ attrs, listeners, removed: false });
        }
        return node;
      };

      const fakeDoc = {
        head: { appendChild: (n: unknown) => n },
        body: {
          append: (...ns: Array<{ remove?: () => void; tagName?: string }>) =>
            bodyChildren.push(...ns),
          appendChild: (n: { remove?: () => void; tagName?: string }) => {
            bodyChildren.push(n);
            return n;
          },
        },
        documentElement: { classList: { contains: () => false } },
        defaultView: null,
        querySelector: () => null,
        createElement: (tag: string) => {
          const n = makeNode(tag);
          n.ownerDocument = fakeDoc;
          return n;
        },
      } as unknown as Document;

      const atlasEl = makeNode('dialog');
      atlasEl.ownerDocument = fakeDoc;

      const posted: Array<{ data: WorldScreensPortPayload; transfer?: Transferable[] }> = [];
      const renderPort = {
        postMessage(data: WorldScreensPortPayload, transfer?: Transferable[]) {
          posted.push({ data, transfer });
        },
      } as unknown as MessagePort;

      const fakeApp = {
        spec,
        fovDeg: 80,
        flags: ['world-screens'],
        readLiveView: () => ({ pos: { ts0: 0, s: 10, u: 0, h: 12 }, look: [0, 0] as const }),
        readCurrentView: () => ({
          pos: { ts0: 0, s: 10, u: 0, h: 12 },
          look: [0, 0] as const,
          timeS: 0,
        }),
        onRingChange: () => () => {},
        exitPointerLock: () => {},
      } as unknown as Pick<
        App,
        'spec' | 'fovDeg' | 'readLiveView' | 'readCurrentView' | 'onRingChange' | 'exitPointerLock'
      > & { readonly flags?: readonly string[] };

      const boot = attachWorldScreens(fakeApp, {
        doc: fakeDoc,
        canvas: null,
        renderPort,
        atlasElement: atlasEl as unknown as HTMLElement,
      });

      // Must NOT transfer control to offscreen or post initHostCanvas under 2d-bitmap-bridge.
      expect(transferControlToOffscreen).not.toHaveBeenCalled();
      expect(posted.some((m) => m.data.type === 'initHostCanvas')).toBe(false);
      expect(createdCanvases.length).toBeGreaterThanOrEqual(2);
      expect(createdCanvases[0]?.attrs.get('content')).toBe('drawable');
      expect(createdCanvases[0]?.attrs.has('layoutsubtree')).toBe(true);

      // Fire paint on the screen's dedicated 2D host canvas -> uploads transferable ImageBitmap.
      const screenHost = createdCanvases.find((c) => c.attrs.get('data-aw-ws-2d-host') === 'true');
      expect(screenHost).toBeDefined();
      for (const fn of screenHost?.listeners.get('paint') ?? []) fn({ type: 'paint' });
      await Promise.resolve();
      await Promise.resolve();

      const uploadMsg = posted.find((m) => m.data.type === 'uploadFrame');
      expect(uploadMsg).toBeDefined();
      if (uploadMsg?.data.type === 'uploadFrame') {
        expect(uploadMsg.data.frame.payload.kind).toBe('bitmap');
      }
      expect(uploadMsg?.transfer).toHaveLength(1);

      boot.stop();
      expect(bodyChildren).toHaveLength(0);
    } finally {
      if (origGpuQueue === undefined) delete (globalThis as { GPUQueue?: unknown }).GPUQueue;
      else (globalThis as { GPUQueue?: unknown }).GPUQueue = origGpuQueue;
      if (origCtx2d === undefined) {
        delete (globalThis as { CanvasRenderingContext2D?: unknown }).CanvasRenderingContext2D;
      } else {
        (globalThis as { CanvasRenderingContext2D?: unknown }).CanvasRenderingContext2D = origCtx2d;
      }
      if (origCreateImageBitmap === undefined) {
        delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
      } else {
        (globalThis as { createImageBitmap?: unknown }).createImageBitmap = origCreateImageBitmap;
      }
    }
  });
});
