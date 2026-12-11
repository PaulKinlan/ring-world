// Unit tests for `arch-telescope/patch-worker.ts` & main-thread worker offload in
// `arch-telescope/boot.ts` (#5147).
import type { RingSpec } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { ringContext, type TelescopePatch, telescopePatch } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachArchTelescope } from './boot.ts';
import {
  attachTelescopePatchWorker,
  collectPatchTransferBuffers,
  type TelescopePatchWorkerRequest,
  type TelescopePatchWorkerResponse,
  type TelescopePatchWorkerScope,
} from './patch-worker.ts';

function makeFakeDoc() {
  const createEl = (tag: string): Record<string, unknown> => {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Array<() => void>>();
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      hidden: false,
      disabled: false,
      dataset: {} as Record<string, string>,
      children: [] as unknown[],
      classList: { add() {}, remove() {}, contains: () => false },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener: (ev: string, fn: () => void) => {
        const list = listeners.get(ev) ?? [];
        list.push(fn);
        listeners.set(ev, list);
      },
      append: (...nodes: unknown[]) => void (el.children as unknown[]).push(...nodes),
      appendChild: (node: unknown) => {
        (el.children as unknown[]).push(node);
        return node;
      },
      replaceChildren: (...nodes: unknown[]) => {
        el.children = [...nodes];
      },
      remove() {},
    };
    return el;
  };
  return {
    head: createEl('head'),
    body: createEl('body'),
    activeElement: null,
    createElement: createEl,
    getElementById: () => null,
    querySelector: () => null,
  } as unknown as Document;
}

function makeFakeWin() {
  const target = new EventTarget();
  return {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  } as unknown as Window & typeof globalThis;
}

function makeInProcessWorker(opts: { readonly deferDeliveries?: boolean } = {}) {
  const hostTarget = new EventTarget();
  const workerTarget = new EventTarget();
  const sentTransfers: Transferable[][] = [];
  const pendingReplies: Array<() => void> = [];
  let terminated = false;
  let generateCount = 0;

  const workerScope: TelescopePatchWorkerScope = {
    addEventListener(type, listener) {
      workerTarget.addEventListener(type, listener as EventListener);
    },
    postMessage(msg: TelescopePatchWorkerResponse, transfer: Transferable[] = []) {
      if (terminated) return;
      sentTransfers.push(transfer);
      const deliver = () => {
        if (terminated) return;
        hostTarget.dispatchEvent(new MessageEvent('message', { data: msg }));
      };
      if (opts.deferDeliveries) pendingReplies.push(deliver);
      else queueMicrotask(deliver);
    },
  };

  attachTelescopePatchWorker(workerScope, {
    ringContext,
    telescopePatch,
  });

  const worker = {
    addEventListener: hostTarget.addEventListener.bind(hostTarget),
    removeEventListener: hostTarget.removeEventListener.bind(hostTarget),
    postMessage(msg: TelescopePatchWorkerRequest) {
      if (terminated) return;
      if (msg.type === 'generate') generateCount++;
      queueMicrotask(() => {
        if (terminated) return;
        workerTarget.dispatchEvent(new MessageEvent('message', { data: msg }));
      });
    },
    terminate() {
      terminated = true;
    },
  } as unknown as Worker;

  return {
    worker,
    sentTransfers,
    pendingReplies,
    isTerminated: () => terminated,
    getGenerateCount: () => generateCount,
    flushReplies() {
      while (pendingReplies.length > 0) {
        pendingReplies.shift()?.();
      }
    },
    emitError() {
      hostTarget.dispatchEvent(new Event('error'));
    },
  };
}

describe('arch-telescope off-thread patch worker (#5147)', () => {
  it('collects unique standalone ArrayBuffers for zero-copy transfer', () => {
    const shared = new ArrayBuffer(64);
    const sliceA = new Uint8Array(shared, 0, 16);
    const patch = {
      heights: new Float32Array(16),
      cover: new Uint8Array(16),
      water: new Uint8Array(16),
      cloud: new Uint8Array(16),
      albedo: new Uint8Array(64),
    };
    expect(collectPatchTransferBuffers(patch)).toHaveLength(5);
    expect(collectPatchTransferBuffers({ ...patch, water: sliceA })).toHaveLength(4);
  });

  it('drops superseded queued generate requests while awaiting pluggable generator load', async () => {
    const { spec } = ringSpecFromName('telescope-worker-async-gen', presets.small);
    const rk = ringKey(spec);
    let resolveLoad!: () => void;
    const responses: TelescopePatchWorkerResponse[] = [];
    const target = new EventTarget();
    const telescopeSpy = vi.fn(telescopePatch);

    attachTelescopePatchWorker(
      {
        addEventListener: (t, fn) => target.addEventListener(t, fn as EventListener),
        postMessage: (msg) => void responses.push(msg),
      },
      {
        ringContext,
        telescopePatch: telescopeSpy,
        needsWorldGeneratorLoad: () => true,
        ensureGeneratorForSpec: () =>
          new Promise<void>((resolve) => {
            resolveLoad = resolve;
          }),
      },
    );

    target.dispatchEvent(new MessageEvent('message', { data: { type: 'setRing', spec } }));
    target.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'generate',
          reqId: 1,
          ringKey: rk,
          patchKey: `${rk}|0|0|0`,
          centre: { ts0: 10, s: 0, u: 0 },
          widthM: 8192,
          timeS: 0,
        },
      }),
    );
    target.dispatchEvent(
      new MessageEvent('message', {
        data: {
          type: 'generate',
          reqId: 2,
          ringKey: rk,
          patchKey: `${rk}|0|1|0`,
          centre: { ts0: 200, s: 0, u: 0 },
          widthM: 8192,
          timeS: 0,
        },
      }),
    );

    resolveLoad();
    await new Promise((r) => setTimeout(r, 10));

    expect(telescopeSpy).toHaveBeenCalledTimes(1);
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({ type: 'patch', reqId: 2, patchKey: `${rk}|0|1|0` });
  });

  it('spawns lazily only on ground aim, transfers patch arrays, discards stale replies, and terminates on stop()', async () => {
    const { spec } = ringSpecFromName('telescope-boot-worker', presets.small);
    let spawnCount = 0;
    let fakeWorker!: ReturnType<typeof makeInProcessWorker>;
    const patches: TelescopePatch[] = [];
    const state = {
      pos: { ts0: 10, s: 5, u: 0, h: 40 },
      look: [Math.PI / 2, 0.6] as [number, number],
    };

    const app = {
      spec: spec as RingSpec,
      flags: ['arch-telescope'],
      fovDeg: 80,
      sim: { send() {} },
      readLiveView: () => ({ tick: 1, pos: state.pos, look: state.look }),
      exitPointerLock() {},
    } as unknown as App;

    const c = attachArchTelescope(app, {
      doc: makeFakeDoc(),
      win: makeFakeWin(),
      now: () => 1_797_000_000_000,
      createPatchWorker: () => {
        spawnCount++;
        fakeWorker = makeInProcessWorker({ deferDeliveries: true });
        return fakeWorker.worker;
      },
      renderSender: {
        view() {},
        patch: (_k, p) => void patches.push(p as TelescopePatch),
        lower() {},
        close() {},
      },
    });

    // Cold boot (lowered) and open sky aim spawn zero workers.
    expect(spawnCount).toBe(0);
    c.raise(true);
    c.refresh(true);
    expect(spawnCount).toBe(0);

    // Pointing at the arch spawns 1 worker and requests patch reqId=1 without blocking main thread.
    state.look = [0, 0.9];
    c.refresh(true);
    expect(spawnCount).toBe(1);
    expect(patches).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 10));
    expect(fakeWorker.getGenerateCount()).toBe(1);
    expect(fakeWorker.pendingReplies).toHaveLength(1);

    // Zoom in & slew to a different level/block before reqId=1 delivers -> reqId=2 supersedes reqId=1.
    const firstReply = fakeWorker.pendingReplies.shift();
    expect(firstReply).toBeDefined();
    c.zoomBy(12);
    state.pos = { ts0: 500, s: 5, u: 0, h: 40 };
    c.refresh(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(fakeWorker.getGenerateCount()).toBe(2);
    expect(fakeWorker.sentTransfers[0]).toHaveLength(5);

    // Late arrival of reqId=1 is dropped cleanly; reqId=2 renders.
    firstReply?.();
    expect(patches).toHaveLength(0);
    fakeWorker.flushReplies();
    expect(patches).toHaveLength(1);

    // Lowering the telescope cancels any in-flight reply.
    c.zoomBy(-6);
    c.refresh(true);
    await new Promise((r) => setTimeout(r, 10));
    c.raise(false);
    fakeWorker.flushReplies();
    expect(patches).toHaveLength(1);

    // Worker failure falls back gracefully to synchronous patch generation.
    c.raise(true);
    c.refresh(true);
    await new Promise((r) => setTimeout(r, 10));
    fakeWorker.emitError();
    expect(patches).toHaveLength(2);
    expect(fakeWorker.isTerminated()).toBe(true);

    c.stop();
  });
});
