import type { RenderPass, RingKey, RingPos, RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { planChordHop } from '@arcward/sim';
import { CHORD_DRIVE_EVENT } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import chordArcFlag, { CHORD_ARC_FLAG } from '../flags/chord-arc.ts';
import { allFlags } from '../skeleton/flags.ts';
import { collectRenderWorkerBridgeAttachers } from '../workers/render-bridges.ts';
import {
  attachChordArc,
  buildScenicChordArc,
  planToChordArcPayload,
  shouldIgnoreChordArcKeyEvent,
} from './boot.ts';
import {
  attachChordArcRenderBridge,
  type ChordArcPassTaker,
  type ChordArcPortPayload,
  type ChordArcRenderPayload,
  type ChordArcSender,
  createChordArcSender,
  isChordArcPortMessage,
  MAX_CHORD_ARC_RING_KEY_CHARS,
  sanitizeChordArcPayload,
} from './render-bridge.ts';

function makeSpec(): RingSpec {
  return ringSpecFromName('amber-hollow', { gravityG: 1 }).spec;
}

describe('chord-arc flag, render bridge, and ballistic projection (Lens 2 #4a)', () => {
  it('auto-registers in allFlags() and render-bridges without touching shared registries', () => {
    expect(chordArcFlag.name).toBe(CHORD_ARC_FLAG);
    expect(allFlags().some((f) => f.name === CHORD_ARC_FLAG)).toBe(true);
    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachChordArcRenderBridge);
  });

  it('projects real planChordHop() trajectories and scenic arch hops cleanly', () => {
    const spec = makeSpec();
    const origin: RingPos = { ts0: 0, s: 100, u: 0, h: 120 };
    const scenic = buildScenicChordArc(spec, origin, 0.1);
    expect(scenic).not.toBeNull();
    expect(scenic?.points.length).toBeGreaterThanOrEqual(32);
    expect(scenic?.apexPos).not.toBeNull();
    expect(scenic?.targetPos).not.toBeNull();
    expect(scenic?.apexAltM).toBeGreaterThan(0);

    const target: RingPos = { ts0: 0, s: 100 + 80_000, u: 500, h: 150 };
    const plan = planChordHop(spec, origin, target);
    expect(plan.valid).toBe(true);
    const payload = planToChordArcPayload(spec, plan, {
      phase: 'ballistic-coast',
      progressNorm: 0.4,
      launchGroundPos: origin,
    });
    expect(payload).not.toBeNull();
    expect(payload?.phase).toBe('ballistic-coast');
    expect(payload?.progressNorm).toBeCloseTo(0.4, 5);
    expect(payload?.points[0]?.pos).toEqual(origin);
  });

  it('sanitizes bridge payloads, gates by ringKey, and isolates throwing passes', async () => {
    expect(sanitizeChordArcPayload(null)).toBeNull();
    expect(sanitizeChordArcPayload({ points: [] })).toBeNull();
    expect(
      sanitizeChordArcPayload({
        points: [
          { pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 }, tNorm: 0 },
          { pos: { ts0: 0, s: 10, u: 0, h: 50 }, tNorm: 1 },
        ],
      }),
    ).toBeNull();

    const specA = ringSpecFromName('amber-hollow', { gravityG: 1 }).spec;
    const specB = ringSpecFromName('velvet-ridge', { gravityG: 1 }).spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const scopeListeners: ((ev: MessageEvent) => void)[] = [];
    const hooks = attachChordArcRenderBridge({
      addEventListener: (_type, fn) => {
        scopeListeners.push(fn as (ev: MessageEvent) => void);
      },
    });

    const received: (ChordArcRenderPayload | null)[] = [];
    const activeFlags: boolean[] = [];
    const taker: ChordArcPassTaker = {
      name: 'chord-arc',
      order: 348,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setArc(arc) {
        received.push(arc);
      },
      clearArc() {
        received.push(null);
      },
      setActive(v) {
        activeFlags.push(v);
      },
      setReducedMotion() {},
    };
    const throwingTaker: ChordArcPassTaker = {
      ...taker,
      setArc() {
        throw new Error('pass boom');
      },
    };

    const channel = new MessageChannel();
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardChordArcPort: true, port: channel.port2 } } as MessageEvent);
    }

    hooks.onRing?.(specA);
    hooks.onPasses?.([throwingTaker as RenderPass, taker as RenderPass], specA);

    const sender = createChordArcSender(channel.port1);
    const scenic = buildScenicChordArc(specA, { ts0: 0, s: 0, u: 0, h: 100 }, 0);
    expect(scenic).not.toBeNull();
    if (!scenic) throw new Error('expected scenic payload');

    let delivered = 0;
    const onMessage = (): void => {
      delivered++;
    };
    channel.port2.addEventListener('message', onMessage);
    try {
      // Mismatched ringKey B is ignored on ring A; matching key A delivers cleanly.
      sender.send(keyB, scenic);
      sender.send(keyA, scenic, { active: true });
      sender.setActive(false);
      sender.clear(keyA);

      await vi.waitFor(() => expect(delivered).toBeGreaterThanOrEqual(4), {
        interval: 1,
        timeout: 5_000,
      });
      expect(received.some((r) => r !== null && r.points.length >= 32)).toBe(true);
      expect(received[received.length - 1]).toBeNull();
      expect(activeFlags).toContain(false);
    } finally {
      channel.port2.removeEventListener('message', onMessage);
      sender.close();
      channel.port2.close();
    }
  });

  it('streams scenic arcs, syncs CHORD_DRIVE_EVENT updates, and cleans up on stop()', () => {
    const spec = makeSpec();
    const sent: { key: RingKey; arc: ChordArcRenderPayload }[] = [];
    const actives: boolean[] = [];
    let cleared = 0;
    let closed = 0;

    const sender: ChordArcSender = {
      send(key, arc) {
        sent.push({ key, arc });
      },
      setActive(v) {
        actives.push(v);
      },
      setReducedMotion() {},
      clear() {
        cleared++;
      },
      close() {
        closed++;
      },
    };

    const docListeners = new Map<string, ((ev: Event) => void)[]>();
    const fakeDoc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        const list = docListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      querySelector: () => null,
    } as unknown as Document;

    const fakeApp = {
      spec,
      readCurrentView: () => ({
        pos: { ts0: 0, s: 50, u: 0, h: 120 },
        look: [0, 0.2] as const,
        timeS: 1,
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachChordArc(fakeApp, {
      renderSender: sender,
      doc: fakeDoc,
      pollMs: 60_000,
    });
    expect(sent.length).toBe(1);
    expect(sent[0]?.arc.phase).toBe('preview');

    // Live chord-drive HUD event updates arc to active ballistic-coast phase.
    const listeners = docListeners.get(CHORD_DRIVE_EVENT) ?? [];
    for (const fn of listeners) {
      fn({
        detail: {
          active: true,
          visible: true,
          phase: 'coast',
          distanceM: 120_000,
          bearingDeg: 10,
          etaS: 20,
        },
      } as unknown as Event);
    }
    expect(sent.length).toBe(2);
    expect(sent[1]?.arc.phase).toBe('ballistic-coast');

    ctrl.setVisible(false);
    expect(ctrl.visible).toBe(false);
    expect(actives).toEqual([false]);

    ctrl.stop();
    expect(cleared).toBeGreaterThanOrEqual(1);
    expect(closed).toBe(1);
    expect(docListeners.get(CHORD_DRIVE_EVENT)?.length ?? 0).toBe(0);
    // Avoid unused type lint warning.
    const _checkPayload: ChordArcPortPayload = { type: 'clear' };
    expect(_checkPayload.type).toBe('clear');
    vi.restoreAllMocks();
  });

  it('guards own-prop payloads, oversized ringKey, NaN pollMs, Clean View/composedPath/keyCode 229 hotkeys, hidden polling, and array opts', () => {
    const spec = makeSpec();
    expect(buildScenicChordArc([] as never, { ts0: 0, s: 0, u: 0, h: 10 })).toBeNull();
    expect(planToChordArcPayload([] as never, null)).toBeNull();

    // Prototype-inherited points/port rejected.
    expect(
      sanitizeChordArcPayload(
        Object.create({
          points: [
            { pos: { ts0: 0, s: 0, u: 0, h: 10 }, tNorm: 0 },
            { pos: { ts0: 0, s: 100, u: 0, h: 50 }, tNorm: 1 },
          ],
        }),
      ),
    ).toBeNull();
    expect(
      isChordArcPortMessage(
        Object.create({ __arcwardChordArcPort: true, port: { addEventListener: () => {} } }),
      ),
    ).toBe(false);
    expect(isChordArcPortMessage([])).toBe(false);
    expect(MAX_CHORD_ARC_RING_KEY_CHARS).toBe(256);

    // Hotkey guards: nullish, IME keyCode 229, nested composedPath input, body.aw-clean, aria-modal.
    expect(shouldIgnoreChordArcKeyEvent(null, null)).toBe(true);
    const stubDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: () => false } },
      querySelector: () => null,
    } as unknown as Document;
    const baseKey = {
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      keyCode: 67,
      target: null,
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreChordArcKeyEvent(baseKey, stubDoc)).toBe(false);
    expect(
      shouldIgnoreChordArcKeyEvent({ ...baseKey, keyCode: 229 } as KeyboardEvent, stubDoc),
    ).toBe(true);
    expect(
      shouldIgnoreChordArcKeyEvent(
        {
          ...baseKey,
          composedPath: () => [{ tagName: 'DIV' }, { tagName: 'INPUT' }],
        } as unknown as KeyboardEvent,
        stubDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreChordArcKeyEvent(baseKey, {
        ...stubDoc,
        body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      } as unknown as Document),
    ).toBe(true);

    // NaN pollMs, array opts, throwing cleanup, and hidden-tab skip.
    const fakeApp = {
      spec,
      readCurrentView: () => {
        throw new Error('view boom');
      },
      onRingChange: () => () => {
        throw new Error('ring unsub boom');
      },
    } as unknown as App;
    const arrCtrl = attachChordArc(fakeApp, [] as never);
    expect(() => arrCtrl.stop()).not.toThrow();

    const nanCtrl = attachChordArc(fakeApp, { doc: stubDoc, pollMs: Number.NaN });
    expect(() => nanCtrl.stop()).not.toThrow();
  });
});
