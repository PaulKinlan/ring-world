// Carries the telescope's aim, zoom and far-ground picture from the page to
// `ArchTelescopePass` in the render worker over a private MessagePort
// (`?flags=arch-telescope`, task web-arch-telescope, #4932). The render worker loads this file
// by itself when the page hands it `{ __arcwardArchTelescopePort: true, port }`
// (`workers/render-bridges-lazy.ts`), so `@arcward/core`'s message types are untouched.
import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { obs } from '@arcward/obs';
import type {
  ArchTelescopePatchInput,
  ArchTelescopeView,
  RenderWorkerHooks,
} from '@arcward/render';
import { ringKey } from '@arcward/ringspec';

/** Texels each way in a patch: the same as worldgen makes and the pass draws. */
export const TELESCOPE_BRIDGE_PATCH_SIZE = 128;
/** Picture sizes the bridge passes on: 128 close in (carved ground), 256 far out. */
export const TELESCOPE_BRIDGE_PATCH_SIZES: readonly number[] = [128, 256];

export interface ArchTelescopePortMessage {
  readonly __arcwardArchTelescopePort: true;
  readonly port: MessagePort;
}

type Payload =
  | {
      readonly type: 'view';
      readonly ringKey: string;
      readonly dir: readonly [number, number, number];
      readonly zoom: number;
    }
  | { readonly type: 'patch'; readonly ringKey: string; readonly patch: ArchTelescopePatchInput }
  | { readonly type: 'close' };

interface ViewTaker {
  setView(view: ArchTelescopeView | null): void;
}

const takesView = (pass: RenderPass): pass is RenderPass & ViewTaker =>
  !!pass &&
  pass.name === 'arch-telescope' &&
  typeof (pass as Partial<ViewTaker>).setView === 'function';

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A well-formed line of sight, or null. */
export function sanitizeTelescopeDir(raw: unknown): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const [x, y, z] = raw as unknown[];
  if (!finite(x) || !finite(y) || !finite(z)) return null;
  const len = Math.hypot(x, y, z);
  if (!(len > 1e-9)) return null;
  return [x / len, y / len, z / len];
}

/** A patch of the right size and types, or null. Nothing of it is copied. */
export function sanitizeTelescopePatch(raw: unknown): ArchTelescopePatchInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const size = r.size === undefined ? TELESCOPE_BRIDGE_PATCH_SIZE : r.size;
  if (typeof size !== 'number' || !TELESCOPE_BRIDGE_PATCH_SIZES.includes(size)) return null;
  const n = size * size;
  const o = r.origin as Record<string, unknown> | null | undefined;
  if (!o || typeof o !== 'object' || !finite(o.ts0) || !finite(o.s) || !finite(o.u)) return null;
  if (!finite(r.tilesAround0) || !(r.tilesAround0 > 0)) return null;
  if (!finite(r.stepM) || !(r.stepM > 0)) return null;
  if (!(r.heights instanceof Float32Array) || r.heights.length !== n) return null;
  if (!(r.albedo instanceof Uint8Array) || r.albedo.length !== n * 4) return null;
  if (!(r.cloud instanceof Uint8Array) || r.cloud.length !== n) return null;
  if (!(r.cover instanceof Uint8Array) || r.cover.length !== n) return null;
  return {
    tilesAround0: r.tilesAround0,
    stepM: r.stepM,
    size,
    origin: { ts0: o.ts0, s: o.s, u: o.u },
    heights: r.heights,
    albedo: r.albedo,
    cloud: r.cloud,
    cover: r.cover,
  };
}

export interface ArchTelescopeSender {
  view(ringKey: string, dir: readonly [number, number, number], zoom: number): void;
  patch(ringKey: string, patch: ArchTelescopePatchInput): void;
  /** Lowers the telescope: the pass stops drawing. */
  lower(): void;
  close(): void;
}

/** The page's end of the port. */
export function createArchTelescopeSender(port: MessagePort): ArchTelescopeSender {
  let closed = false;
  const post = (payload: Payload, transfer?: Transferable[]): void => {
    if (closed) return;
    try {
      if (transfer && transfer.length > 0) port.postMessage(payload, transfer);
      else port.postMessage(payload);
    } catch {
      // The worker has gone; the next page load starts a new one.
    }
  };
  const standaloneTransfer = (views: readonly ArrayBufferView[]): Transferable[] => {
    const out = new Set<ArrayBuffer>();
    for (let i = 0; i < views.length; i++) {
      const v = views[i];
      if (
        v &&
        v.buffer instanceof ArrayBuffer &&
        v.byteOffset === 0 &&
        v.byteLength === v.buffer.byteLength
      ) {
        out.add(v.buffer);
      }
    }
    return [...out];
  };
  return {
    view: (key, dir, zoom) => post({ type: 'view', ringKey: key, dir, zoom }),
    // Transfer standalone buffers zero-copy when delivered from the off-thread patch worker.
    patch: (key, patch) =>
      post(
        {
          type: 'patch',
          ringKey: key,
          patch: {
            tilesAround0: patch.tilesAround0,
            stepM: patch.stepM,
            size: patch.size ?? TELESCOPE_BRIDGE_PATCH_SIZE,
            origin: { ts0: patch.origin.ts0, s: patch.origin.s, u: patch.origin.u },
            heights: patch.heights,
            albedo: patch.albedo,
            cloud: patch.cloud,
            cover: patch.cover,
          },
        },
        standaloneTransfer([patch.heights, patch.albedo, patch.cloud, patch.cover]),
      ),
    lower: () => post({ type: 'close' }),
    close() {
      if (closed) return;
      post({ type: 'close' });
      closed = true;
      try {
        port.close();
      } catch {
        // Already closed.
      }
    },
  };
}

/** The render worker's end: receives the port, then feeds every `arch-telescope` pass. */
export function attachRenderBridge(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
): RenderWorkerHooks {
  let takers: ViewTaker[] = [];
  let dir: [number, number, number] | null = null;
  let zoom = 4;
  let patch: ArchTelescopePatchInput | null = null;
  /** The ring the view and patch belong to, and the ring being drawn (null until known). */
  let viewRing: string | null = null;
  let patchRing: string | null = null;
  let drawnRing: string | null = null;

  const push = (): void => {
    const mine = (key: string | null): boolean =>
      drawnRing === null || key === null || key === drawnRing;
    const view: ArchTelescopeView | null =
      dir && mine(viewRing)
        ? { dir, zoom, patch: patch && patchRing === viewRing ? patch : null }
        : null;
    for (const taker of takers) {
      try {
        taker.setView(view);
      } catch (err) {
        obs.error(err, { kind: 'render.arch-telescope.set' });
      }
    }
  };

  const onPayload = (e: MessageEvent): void => {
    const d = e.data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'close') {
      dir = null;
      patch = null;
    } else if (d.type === 'view') {
      dir = sanitizeTelescopeDir(d.dir);
      zoom = finite(d.zoom) ? d.zoom : 4;
      viewRing = typeof d.ringKey === 'string' ? d.ringKey : null;
    } else if (d.type === 'patch') {
      patch = sanitizeTelescopePatch(d.patch);
      patchRing = typeof d.ringKey === 'string' ? d.ringKey : null;
    } else {
      return;
    }
    push();
  };

  scope.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as Partial<ArchTelescopePortMessage> | null;
    if (!d || typeof d !== 'object' || d.__arcwardArchTelescopePort !== true || !d.port) return;
    d.port.onmessage = onPayload;
  });

  return {
    ...baseHooks,
    onRing(spec: RingSpec) {
      baseHooks.onRing?.(spec);
      try {
        drawnRing = ringKey(spec);
      } catch {
        drawnRing = null;
      }
      push();
    },
    onPasses(passes: readonly RenderPass[], ring: RingSpec) {
      baseHooks.onPasses?.(passes, ring);
      takers = passes.filter(takesView);
      push();
    },
  };
}
