// Real Chromium Web Worker verification for `apps/web/src/workers/net.ts`:
// Spawns the actual Vite-bundled dedicated multiplayer Web Worker, transfers a Render Worker
// MessagePort directly to it, and verifies BOTH lock-free SharedArrayBuffer seqlock (when
// crossOriginIsolated) AND zero-copy Float32Array Transferable delivery to `attachExplorerAvatarsRenderBridge`.
import type { RenderPass, RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachExplorerAvatars, buildPreviewAvatars } from '../avatars/boot.ts';
import {
  type AvatarBridgeItem,
  attachExplorerAvatarsRenderBridge,
  type ExplorerAvatarsPassTaker,
} from '../avatars/render-bridge.ts';
import { acquireSharedNetWorkerHost } from './net-worker-host.ts';

function makeSpec(name = 'amber-hollow'): RingSpec {
  return ringSpecFromName(name, { gravityG: 1 }).spec;
}

describe('dedicated multiplayer net Web Worker (real Chromium Worker)', () => {
  it('boots apps/web/src/workers/net.ts, transfers renderPort directly, and streams packed avatars off the main thread', async () => {
    const spec = makeSpec('amber-hollow');
    const key = ringKey(spec);
    const host = acquireSharedNetWorkerHost();
    expect(host).not.toBeNull();
    expect(host?.mode).toBe('worker');
    if (!host) return;

    const renderCh = new MessageChannel();
    const rawRenderMsgTypes: string[] = [];
    renderCh.port2.addEventListener('message', (ev) => {
      if (ev.data && typeof ev.data.type === 'string') {
        rawRenderMsgTypes.push(ev.data.type);
      }
    });

    const scopeListeners: ((ev: MessageEvent) => void)[] = [];
    const hooks = attachExplorerAvatarsRenderBridge({
      addEventListener: (_type, fn) => scopeListeners.push(fn as (ev: MessageEvent) => void),
    });
    const received: AvatarBridgeItem[][] = [];
    const taker: ExplorerAvatarsPassTaker = {
      name: 'explorer-avatars',
      order: 349,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setAvatars(list) {
        received.push([...list]);
      },
      clearAvatars() {
        received.push([]);
      },
    };
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardExplorerAvatarsPort: true, port: renderCh.port2 } } as MessageEvent);
    }
    hooks.onRing?.(spec);
    hooks.onPasses?.([taker as RenderPass], spec);

    const transportModes: string[] = [];
    const unsubStatus = host.subscribe((msg) => {
      if (msg.type === 'av:status') transportModes.push(msg.transportMode);
    });

    const fakeApp = {
      spec,
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachExplorerAvatars(fakeApp, {
      renderPort: renderCh.port1,
      netHost: host,
      tickMs: 60_000,
    });

    try {
      const preview = buildPreviewAvatars({ ts0: 0, s: 250, u: 0, h: 20 });
      ctrl.ingest(preview);

      // Wait for the named avatar batch AND the worker's `av:status` transportMode report
      // together (renderPort & Worker channels race independently under load; #4986/#4987).
      await vi.waitFor(
        () => {
          expect((received.at(-1) ?? []).map((a) => a.id)).toEqual([
            'human-wayfarer',
            'agent:surveyor-01',
          ]);
          // In COOP/COEP isolated Chromium, the net worker upgrades automatically to SharedArrayBuffer
          // seqlock; in copy/non-isolated Chromium, it uses zero-copy Float32Array Transferables.
          if (globalThis.crossOriginIsolated === true && typeof SharedArrayBuffer === 'function') {
            expect(transportModes).toContain('sab');
            expect(rawRenderMsgTypes).toContain('attachAvatarsSab');
            expect(rawRenderMsgTypes).toContain('sabUpdate');
          } else {
            expect(transportModes).toContain('transferable');
            expect(rawRenderMsgTypes).toContain('setAvatarsPacked');
          }
        },
        { interval: 5, timeout: 10_000 },
      );

      // Attach must never emit placeholder `*:slot-N` IDs into taker batches (#4986).
      for (const batch of received) {
        for (const item of batch) {
          expect(item.id).not.toContain(':slot-');
        }
      }

      // Human sovereignty: hideAgents filters AI agent inside the real Web Worker.
      ctrl.setHideAgents(true);
      await vi.waitFor(() => expect(received.at(-1)?.map((a) => a.actorKind)).toEqual(['human']), {
        interval: 5,
        timeout: 5_000,
      });

      // Clear empties remote avatars cleanly.
      ctrl.clear();
      await vi.waitFor(() => expect(received.at(-1)).toEqual([]), {
        interval: 5,
        timeout: 5_000,
      });
      expect(key.length).toBeGreaterThan(0);
    } finally {
      unsubStatus();
      ctrl.stop();
      host.release();
      expect(host.closed).toBe(true);
      renderCh.port2.close();
    }
  });
});
