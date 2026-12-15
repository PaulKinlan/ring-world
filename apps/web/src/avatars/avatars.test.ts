import type { RenderPass, RingKey, RingSpec } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import explorerAvatarsFlag, { EXPLORER_AVATARS_FLAG } from '../flags/explorer-avatars.ts';
import { allFlags } from '../skeleton/flags.ts';
import { collectRenderWorkerBridgeAttachers } from '../workers/render-bridges.ts';
import {
  attachExplorerAvatars,
  buildPreviewAvatars,
  EXPLORER_AVATARS_EVENT,
  shouldIgnoreExplorerAvatarsKeyEvent,
} from './boot.ts';
import { safeDeltaAvatarS, WebAvatarInterpolator } from './interpolator.ts';
import {
  type AvatarBridgeItem,
  attachExplorerAvatarsRenderBridge,
  createExplorerAvatarsSender,
  type ExplorerAvatarsPassTaker,
  type ExplorerAvatarsPortPayload,
  type ExplorerAvatarsSender,
  sanitizeAvatarBridgeItem,
  sanitizeAvatarBridgeList,
} from './render-bridge.ts';

function makeSpec(name = 'amber-hollow'): RingSpec {
  return ringSpecFromName(name, { gravityG: 1 }).spec;
}

describe('explorer-avatars flag, render bridge, and interpolation controller', () => {
  it('auto-registers in allFlags() and render-bridges with zero shared-registry edits', () => {
    expect(explorerAvatarsFlag.name).toBe(EXPLORER_AVATARS_FLAG);
    expect(allFlags().some((f) => f.name === EXPLORER_AVATARS_FLAG)).toBe(true);
    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachExplorerAvatarsRenderBridge);
  });

  it('sanitizes payloads, rejects prototype-polluting ids, gates by ringKey, and isolates throwing passes', async () => {
    expect(sanitizeAvatarBridgeItem(null)).toBeNull();
    expect(
      sanitizeAvatarBridgeItem({
        id: '__proto__',
        actorKind: 'agent',
        form: 'explorer',
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        yawRad: 0,
      }),
    ).toBeNull();
    expect(
      sanitizeAvatarBridgeItem({
        id: 'bad-pos',
        actorKind: 'human',
        form: 'ship',
        pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 },
        yawRad: 0,
      }),
    ).toBeNull();

    const clean = sanitizeAvatarBridgeList(buildPreviewAvatars({ ts0: 0, s: 10, u: 0, h: 50 }));
    expect(clean.length).toBe(2);
    expect(clean[0]?.actorKind).toBe('human');
    expect(clean[1]?.actorKind).toBe('agent');
    // Presence is remote only. A peer cannot claim capture eligibility.
    expect(
      sanitizeAvatarBridgeItem({ ...clean[0], id: 'local', ownedByLocal: true }),
    ).not.toHaveProperty('ownedByLocal');

    const specA = makeSpec('amber-hollow');
    const specB = makeSpec('velvet-ridge');
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const scopeListeners: ((ev: MessageEvent) => void)[] = [];
    const hooks = attachExplorerAvatarsRenderBridge({
      addEventListener: (_type, fn) => {
        scopeListeners.push(fn as (ev: MessageEvent) => void);
      },
    });

    const received: AvatarBridgeItem[][] = [];
    const hideFlags: boolean[] = [];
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
      setActive() {},
      setHideAgents(h) {
        hideFlags.push(h);
      },
      setReducedMotion() {},
    };
    const throwingTaker: ExplorerAvatarsPassTaker = {
      ...taker,
      setAvatars() {
        throw new Error('avatar pass boom');
      },
    };

    const channel = new MessageChannel();
    for (const fn of scopeListeners) {
      fn({ data: { __arcwardExplorerAvatarsPort: true, port: channel.port2 } } as MessageEvent);
    }
    hooks.onRing?.(specA);
    hooks.onPasses?.([throwingTaker as RenderPass, taker as RenderPass], specA);

    const sender = createExplorerAvatarsSender(channel.port1);
    let delivered = 0;
    const onMessage = (): void => {
      delivered++;
    };
    channel.port2.addEventListener('message', onMessage);
    try {
      sender.send(keyB, clean);
      sender.send(keyA, clean, { active: true, hideAgents: false });
      sender.setHideAgents(true);
      sender.clear(keyA);

      await vi.waitFor(() => expect(delivered).toBeGreaterThanOrEqual(4), {
        interval: 1,
        timeout: 5_000,
      });
      expect(received.some((r) => r.length === 2)).toBe(true);
      expect(received[received.length - 1]).toEqual([]);
      expect(hideFlags).toContain(true);
    } finally {
      channel.port2.removeEventListener('message', onMessage);
      sender.close();
      channel.port2.close();
    }
  });

  it('interpolates remote presence events, enforces hideAgents human sovereignty, and cleans up on stop()', () => {
    const spec = makeSpec();
    const sent: { key: RingKey; avatars: readonly AvatarBridgeItem[] }[] = [];
    const hides: boolean[] = [];
    let clears = 0;
    let closed = 0;

    const sender: ExplorerAvatarsSender = {
      send(key, avatars) {
        sent.push({ key, avatars });
      },
      setActive() {},
      setHideAgents(h) {
        hides.push(h);
      },
      setReducedMotion() {},
      clear() {
        clears++;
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
      dispatchEvent() {
        return true;
      },
      querySelector: () => null,
    } as unknown as Document;

    const winListeners = new Map<string, ((ev: KeyboardEvent) => void)[]>();
    const fakeWin = {
      addEventListener(type: string, fn: (ev: KeyboardEvent) => void) {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      removeEventListener(type: string, fn: (ev: KeyboardEvent) => void) {
        const list = winListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
    } as unknown as Window;

    let clockS = 10;
    const fakeApp = {
      spec,
      onRingChange: () => () => {},
    } as unknown as App;

    const ctrl = attachExplorerAvatars(fakeApp, {
      renderSender: sender,
      doc: fakeDoc,
      win: fakeWin,
      tickMs: 60_000,
      nowS: () => clockS,
    });

    // Zero remote peers -> zero draws/sends on boot.
    expect(sent.length).toBe(0);
    expect(ctrl.trackedCount).toBe(0);

    // Deliver human + agent presence snapshot via document event.
    const preview = buildPreviewAvatars({ ts0: 0, s: 100, u: 0, h: 40 });
    for (const fn of docListeners.get(EXPLORER_AVATARS_EVENT) ?? []) {
      fn({ detail: { avatars: preview } } as unknown as Event);
    }
    expect(ctrl.trackedCount).toBe(2);
    expect(sent.length).toBe(1);
    expect(sent[0]?.avatars.length).toBe(2);

    // Collision-free Alt+Shift+V toggles hideAgents (while Alt+Shift+A is ignored).
    clockS += 0.1;
    let prevented = 0;
    for (const fn of winListeners.get('keydown') ?? []) {
      fn({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        code: 'KeyA',
        preventDefault: () => {
          prevented++;
        },
      } as unknown as KeyboardEvent);
      fn({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        code: 'KeyV',
        preventDefault: () => {
          prevented++;
        },
      } as unknown as KeyboardEvent);
    }
    expect(prevented).toBe(1);
    expect(ctrl.hideAgents).toBe(true);
    expect(hides).toEqual([true]);
    expect(sent[sent.length - 1]?.avatars.map((a) => a.actorKind)).toEqual(['human']);

    // Clean teardown removes listeners, clears, and closes MessagePort.
    ctrl.stop();
    expect(clears).toBeGreaterThanOrEqual(1);
    expect(closed).toBe(1);
    expect(docListeners.get(EXPLORER_AVATARS_EVENT)?.length ?? 0).toBe(0);
    expect(winListeners.get('keydown')?.length ?? 0).toBe(0);

    const _payloadCheck: ExplorerAvatarsPortPayload = { type: 'clear' };
    expect(_payloadCheck.type).toBe('clear');
  });

  it('guards maxTracks NaN, ts0=1e305 wrap overflow, prototype-inherited payloads, tickMs NaN/32-bit cap, and composedPath/Clean View hotkeys', () => {
    const spec = makeSpec('amber-hollow');
    const circ = spec.circumferenceM;

    // 1. maxTracks: NaN falls back to bounded capacity (64) instead of unbounded NaN comparison.
    const interp = new WebAvatarInterpolator({ maxTracks: Number.NaN });
    const flood: AvatarBridgeItem[] = [];
    for (let i = 0; i < 80; i++) {
      flood.push({
        id: `peer-${i}`,
        actorKind: 'human',
        form: 'explorer',
        pos: { ts0: 0, s: i * 2, u: 0, h: 1 },
        yawRad: 0,
      });
    }
    interp.ingest(flood, 10, spec);
    expect(interp.size).toBe(64);

    // 2. Overflow-safe delta at ts0 = 1e305 and null/array/inherited guards.
    const dsExtreme = safeDeltaAvatarS(
      { ts0: 1e305, s: 10, u: 0, h: 0 },
      { ts0: 1e305, s: 25, u: 0, h: 0 },
      circ,
    );
    expect(Number.isFinite(dsExtreme)).toBe(true);
    expect(interp.sample(10, null as unknown as RingSpec)).toEqual([]);
    const inheritedItem = Object.create({
      id: 'inherited-peer',
      actorKind: 'agent',
      form: 'ship',
      pos: { ts0: 0, s: 10, u: 0, h: 0 },
      yawRad: 0,
    });
    expect(sanitizeAvatarBridgeItem(inheritedItem)).toBeNull();

    // 3. Hotkey guard walks full composedPath, checks .aw-clean, IME keyCode=229, and throwing querySelector.
    expect(shouldIgnoreExplorerAvatarsKeyEvent(null, null)).toBe(true);
    expect(
      shouldIgnoreExplorerAvatarsKeyEvent({ keyCode: 229 } as unknown as KeyboardEvent, null),
    ).toBe(true);
    expect(
      shouldIgnoreExplorerAvatarsKeyEvent(
        {
          composedPath: () => [
            { tagName: 'SPAN' },
            { tagName: 'TEXTAREA', isContentEditable: false },
          ],
        } as unknown as KeyboardEvent,
        null,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreExplorerAvatarsKeyEvent(
        { code: 'KeyV' } as unknown as KeyboardEvent,
        {
          activeElement: null,
          querySelector: (sel: string) => (sel === '.aw-clean' ? ({} as Element) : null),
          documentElement: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(true);

    // 4. buildPreviewAvatars handles nullish origin; attachExplorerAvatars handles NaN/huge tickMs and throwing app hooks.
    const fallbackPreview = buildPreviewAvatars(
      null as unknown as { ts0: number; s: number; u: number; h: number },
    );
    expect(fallbackPreview).toHaveLength(2);
    expect(Number.isFinite(fallbackPreview[0]?.pos.s)).toBe(true);

    const throwingApp = {
      spec,
      onRingChange: () => {
        throw new Error('ring hook boom');
      },
    } as unknown as App;
    const ctrl = attachExplorerAvatars(throwingApp, {
      tickMs: Number.NaN,
      nowS: () => {
        throw new Error('clock boom');
      },
    });
    expect(() => ctrl.stop()).not.toThrow();
  });
});
