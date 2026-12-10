// Unit tests for ?flags=subsun-glitter boot controller & render-worker MessagePort bridge.
import type { RenderPass, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachSubsunGlitter, SUBSUN_GLITTER_STATE_EVENT } from './boot.ts';
import {
  attachSubsunGlitterRenderBridge,
  createSubsunGlitterSender,
  isSubsunGlitterPortMessage,
  MAX_SUBSUN_GLITTER_RING_KEY_CHARS,
  SUBSUN_GLITTER_PORT_KEY,
  type SubsunGlitterConfigInput,
  sanitizeSubsunGlitterConfig,
} from './render-bridge.ts';

describe('apps/web/subsun-glitter boot & render-bridge', () => {
  const specA = ringSpecFromName('amber-reach', { ringClass: 'small' }).spec;
  const specB = ringSpecFromName('velvet-ridge', { ringClass: 'small' }).spec;
  const keyA = ringKey(specA);

  it('sanitizes configs and port handoff messages with own-property & array guards', () => {
    const inherited = Object.create({ active: false, reducedMotion: true });
    const clean = sanitizeSubsunGlitterConfig(inherited);
    expect(clean.active).toBe(true);
    expect(clean.reducedMotion).toBeUndefined();

    expect(sanitizeSubsunGlitterConfig({ active: false, reducedMotion: true })).toEqual({
      active: false,
      reducedMotion: true,
    });
    expect(sanitizeSubsunGlitterConfig([]).active).toBe(true);

    const ch = new MessageChannel();
    try {
      expect(isSubsunGlitterPortMessage({ [SUBSUN_GLITTER_PORT_KEY]: true, port: ch.port2 })).toBe(
        true,
      );
      expect(
        isSubsunGlitterPortMessage(
          Object.create({ [SUBSUN_GLITTER_PORT_KEY]: true, port: ch.port2 }),
        ),
      ).toBe(false);
      expect(isSubsunGlitterPortMessage({ [SUBSUN_GLITTER_PORT_KEY]: true, port: [] })).toBe(false);
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('bridges active/reducedMotion state to SubsunGlitterPass and isolates ring swaps & throwing hooks', async () => {
    const scope = new EventTarget();
    const baseOnRing = vi.fn(() => {
      throw new Error('base ring boom');
    });
    const hooks = attachSubsunGlitterRenderBridge(scope as unknown as WorkerScope, {
      onRing: baseOnRing,
    });
    const activeHistory: boolean[] = [];
    const reducedHistory: boolean[] = [];
    const fakePass: RenderPass & {
      setActive(a: boolean): void;
      setReducedMotion(r: boolean): void;
    } = {
      name: 'subsun-glitter',
      order: 355,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setActive(a) {
        activeHistory.push(a);
      },
      setReducedMotion(r) {
        reducedHistory.push(r);
      },
    };

    hooks.onPasses?.([fakePass], specA);
    const ch = new MessageChannel();
    let delivered = 0;
    const onMsg = (): void => {
      delivered++;
    };
    ch.port2.addEventListener('message', onMsg);
    try {
      scope.dispatchEvent(
        Object.assign(new Event('message'), {
          data: { [SUBSUN_GLITTER_PORT_KEY]: true, port: ch.port2 },
        }),
      );
      const sender = createSubsunGlitterSender(ch.port1);
      // Oversized ringKey is ignored cleanly.
      sender.send('s'.repeat(MAX_SUBSUN_GLITTER_RING_KEY_CHARS + 1), { active: true });

      sender.send(keyA, { active: true, reducedMotion: true });
      await vi.waitFor(() => expect(delivered).toBeGreaterThanOrEqual(1), {
        interval: 1,
        timeout: 5_000,
      });
      expect(activeHistory.at(-1)).toBe(true);
      expect(reducedHistory.at(-1)).toBe(true);

      // Ring swap disables mismatched pass state cleanly even when baseOnRing throws.
      expect(() => hooks.onRing?.(specB)).not.toThrow();
      expect(baseOnRing).toHaveBeenCalledTimes(1);
      expect(activeHistory.at(-1)).toBe(false);
      sender.close();
    } finally {
      ch.port2.removeEventListener('message', onMsg);
      ch.port2.close();
    }
  });

  it('guards state events, array patches, rejected app.started & cleans up cleanly on stop()', async () => {
    const sent: Array<{ key: string; config: SubsunGlitterConfigInput }> = [];
    const cleared: Array<string | undefined> = [];
    let closed = false;
    const docTarget = new EventTarget();
    const winTarget = new EventTarget();

    const ctrl = attachSubsunGlitter(
      {
        spec: specA,
        onRingChange: () => () => {
          throw new Error('unsub boom');
        },
      } as unknown as App,
      {
        doc: docTarget as unknown as Document,
        win: winTarget as unknown as Window,
        renderSender: {
          send: (key, config) => sent.push({ key, config }),
          setReducedMotion: () => {},
          clear: (key) => cleared.push(key),
          close: () => {
            closed = true;
          },
        },
      },
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.config.active).toBe(true);

    // Array patches and prototype-inherited state events are ignored cleanly.
    ctrl.setSubsunState([] as unknown as Partial<SubsunGlitterConfigInput>);
    expect(sent).toHaveLength(1);
    docTarget.dispatchEvent(
      new CustomEvent(SUBSUN_GLITTER_STATE_EVENT, {
        detail: Object.create({ active: false, reducedMotion: true }),
      }),
    );
    expect(sent.at(-1)?.config.active).toBe(true);

    // Valid event updates state cleanly.
    docTarget.dispatchEvent(
      new CustomEvent(SUBSUN_GLITTER_STATE_EVENT, {
        detail: { active: false, reducedMotion: true },
      }),
    );
    expect(sent.at(-1)?.config.active).toBe(false);
    expect(sent.at(-1)?.config.reducedMotion).toBe(true);

    // Rejected app.started while spec is initially undefined does not cause unhandled rejection.
    const deferredCtrl = attachSubsunGlitter(
      {
        spec: undefined,
        started: Promise.reject(new Error('boot aborted')),
      } as unknown as App,
      { doc: docTarget as unknown as Document, win: winTarget as unknown as Window },
    );
    await Promise.resolve();
    expect(() => deferredCtrl.stop()).not.toThrow();

    expect(() => ctrl.stop()).not.toThrow();
    expect(closed).toBe(true);
    expect(cleared).toContain(keyA);
  });
});
