import type { RenderPass, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { collectRenderWorkerBridgeAttachers } from '../workers/render-bridges.ts';
import {
  attachLoreInscriptionsRenderBridge,
  createLoreInscriptionsSender,
  isLoreInscriptionsPortMessage,
  LORE_INSCRIPTIONS_PORT_FLAG,
  type LoreBuilderStyleFamily,
  type LoreConceptId,
  type LoreInscriptionRenderItem,
  type LoreRingHistoryRenderSpec,
  MAX_LORE_BRIDGE_CONCEPTS,
  MAX_LORE_BRIDGE_ITEM_CONCEPTS,
  MAX_LORE_BRIDGE_ITEMS,
} from './render-bridge.ts';

const CONCEPTS: readonly LoreConceptId[] = [
  'water',
  'station',
  'rim',
  'plates',
  'sun',
  'breach',
  'spinward',
  'antispin',
  'north',
  'south',
  'depth',
  'foundation',
  'danger',
  'repair',
  'machine',
  'garden',
  'sea',
  'river',
  'vault',
  'gate',
  'signal',
  'origin',
  'fall',
  'quiet',
];

function makeHistory(styleFamily: LoreBuilderStyleFamily = 'monolith'): LoreRingHistoryRenderSpec {
  const glyphs = {} as Record<LoreConceptId, LoreRingHistoryRenderSpec['glyphs'][LoreConceptId]>;
  for (let i = 0; i < CONCEPTS.length; i++) {
    const concept = CONCEPTS[i] as LoreConceptId;
    glyphs[concept] = {
      concept,
      strokes: [{ kind: 'line', x1: 0.2, y1: 0.2, x2: 0.8, y2: 0.8 }],
    };
  }
  return { styleFamily, glyphs };
}

function makeItem(siteId: string): LoreInscriptionRenderItem {
  return {
    siteId,
    pos: { ts0: 1, s: 12, u: 4, h: 2 },
    concepts: ['station', 'spinward', 'depth'],
    normal: [0, 0, 1],
    glyphSizeM: 1.2,
    depthHalfM: 1.5,
  };
}

interface FakeInscriptionPass extends RenderPass {
  readonly historyCalls: Array<LoreRingHistoryRenderSpec | null>;
  readonly itemBatches: Array<readonly LoreInscriptionRenderItem[]>;
  readonly decodedCalls: Array<readonly string[]>;
  readonly reducedCalls: boolean[];
  setRingHistory(history: LoreRingHistoryRenderSpec | null): void;
  setInscriptions(items: readonly LoreInscriptionRenderItem[]): void;
  setDecodedConcepts(concepts: Iterable<LoreConceptId | string>): void;
  setReducedMotion(reduced: boolean): void;
}

function makeFakePass(): FakeInscriptionPass {
  const historyCalls: Array<LoreRingHistoryRenderSpec | null> = [];
  const itemBatches: Array<readonly LoreInscriptionRenderItem[]> = [];
  const decodedCalls: Array<readonly string[]> = [];
  const reducedCalls: boolean[] = [];
  return {
    name: 'inscriptions',
    order: 255,
    historyCalls,
    itemBatches,
    decodedCalls,
    reducedCalls,
    async init() {},
    setRing() {},
    encode() {},
    destroy() {},
    setRingHistory(history) {
      historyCalls.push(history);
    },
    setInscriptions(items) {
      itemBatches.push(items);
    },
    setDecodedConcepts(concepts) {
      decodedCalls.push(Array.from(concepts));
    },
    setReducedMotion(reduced) {
      reducedCalls.push(reduced);
    },
  };
}

async function sendAndWaitPortMessage(port: MessagePort, emit: () => void): Promise<void> {
  let delivered = false;
  const onMessage = (): void => {
    delivered = true;
  };
  port.addEventListener('message', onMessage, { once: true });
  try {
    emit();
    await vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 });
  } finally {
    port.removeEventListener('message', onMessage);
  }
}

describe('apps/web/lore-decoder/render-bridge', () => {
  it('validates port handoff messages strictly and auto-discovers via render-bridges', () => {
    const ch = new MessageChannel();
    expect(
      isLoreInscriptionsPortMessage({ [LORE_INSCRIPTIONS_PORT_FLAG]: true, port: ch.port2 }),
    ).toBe(true);
    expect(isLoreInscriptionsPortMessage({ [LORE_INSCRIPTIONS_PORT_FLAG]: true, port: null })).toBe(
      false,
    );
    expect(isLoreInscriptionsPortMessage({ v: 1, type: 'init' })).toBe(false);
    expect(isLoreInscriptionsPortMessage(null)).toBe(false);
    ch.port1.close();
    ch.port2.close();

    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachLoreInscriptionsRenderBridge);
  });

  it('relays script history, inscriptions, decoded concepts & reducedMotion while avoiding redundant atlas rebakes', async () => {
    const scope = new EventTarget();
    const baseInit = vi.fn();
    const baseRing = vi.fn();
    const basePasses = vi.fn();

    const hooks = attachLoreInscriptionsRenderBridge(scope as unknown as WorkerScope, {
      onInit: baseInit,
      onRing: baseRing,
      onPasses: basePasses,
    });

    const specA = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const specB = ringSpecFromName('cobalt-arch', { ringClass: 'ringlet' }).spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);

    const ch = new MessageChannel();
    const sender = createLoreInscriptionsSender(ch.port1);
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { [LORE_INSCRIPTIONS_PORT_FLAG]: true, port: ch.port2 },
      }),
    );

    const historyA = makeHistory('monolith');
    const batchA1 = [makeItem('site:0:0:0')];

    // Send before `onPasses` arrives -> buffered & replayed once passes mount.
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyA, {
        history: historyA,
        items: batchA1,
        decodedConcepts: ['station'],
        reducedMotion: false,
      });
    });

    const pass1 = makeFakePass();
    hooks.onInit?.({ ring: specA } as never);
    expect(baseInit).toHaveBeenCalledTimes(1);

    hooks.onRing?.(specA);
    hooks.onPasses?.([pass1], specA);
    expect(baseRing).toHaveBeenCalledWith(specA);
    expect(basePasses).toHaveBeenCalledWith([pass1], specA);
    expect(pass1.historyCalls).toHaveLength(1);
    expect(pass1.historyCalls[0]?.styleFamily).toBe('monolith');
    expect(pass1.itemBatches.at(-1)).toEqual(batchA1);
    expect(pass1.decodedCalls.at(-1)).toEqual(['station']);
    expect(pass1.reducedCalls.at(-1)).toBe(false);

    // Incremental update on same ring (omitting history) must NOT trigger redundant setRingHistory().
    const batchA2 = [makeItem('site:1:0:0'), makeItem('site:1:0:1')];
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyA, {
        items: batchA2,
        decodedConcepts: ['station', 'spinward'],
        reducedMotion: true,
      });
    });
    expect(pass1.historyCalls).toHaveLength(1);
    expect(pass1.itemBatches.at(-1)).toEqual(batchA2);
    expect(pass1.decodedCalls.at(-1)).toEqual(['station', 'spinward']);
    expect(pass1.reducedCalls.at(-1)).toBe(true);

    // Device recovery (`onPasses` creates a fresh InscriptionPass) -> replays cached history + items!
    const pass2 = makeFakePass();
    hooks.onPasses?.([pass2], specA);
    expect(pass2.historyCalls).toHaveLength(1);
    expect(pass2.historyCalls[0]?.styleFamily).toBe('monolith');
    expect(pass2.itemBatches.at(-1)).toEqual(batchA2);
    expect(pass2.decodedCalls.at(-1)).toEqual(['station', 'spinward']);
    expect(pass2.reducedCalls.at(-1)).toBe(true);

    // Ring switch isolates state: stale ring A batch must not show on ring B!
    hooks.onRing?.(specB);
    expect(pass2.historyCalls.at(-1)).toBeNull();
    expect(pass2.itemBatches.at(-1)).toEqual([]);
    expect(pass2.decodedCalls.at(-1)).toEqual([]);
    expect(pass2.reducedCalls.at(-1)).toBe(false);

    // State sent for ring B arrives cleanly on ring B.
    const historyB = makeHistory('terraced');
    const batchB = [makeItem('site:b:0')];
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(keyB, {
        history: historyB,
        items: batchB,
        decodedConcepts: ['vault'],
        reducedMotion: false,
      });
    });
    expect(pass2.historyCalls.at(-1)?.styleFamily).toBe('terraced');
    expect(pass2.itemBatches.at(-1)).toEqual(batchB);
    expect(pass2.decodedCalls.at(-1)).toEqual(['vault']);

    // Clear resets taker cleanly.
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.clear(keyB);
    });
    expect(pass2.historyCalls.at(-1)).toBeNull();
    expect(pass2.itemBatches.at(-1)).toEqual([]);
    expect(pass2.decodedCalls.at(-1)).toEqual([]);

    sender.close();
  });

  it('deduplicates re-bound ports, validates history shape, and guards malformed specs/passes (#2096)', async () => {
    const scope = new EventTarget();
    const baseRing = vi.fn();
    const basePasses = vi.fn();
    const hooks = attachLoreInscriptionsRenderBridge(scope as unknown as WorkerScope, {
      onRing: baseRing,
      onPasses: basePasses,
    });

    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const pass = makeFakePass();
    hooks.onPasses?.([pass], spec);

    const ch = new MessageChannel();
    const sender = createLoreInscriptionsSender(ch.port1);
    // Re-bind the exact same port twice -> must not register duplicate listeners.
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { [LORE_INSCRIPTIONS_PORT_FLAG]: true, port: ch.port2 },
      }),
    );
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { [LORE_INSCRIPTIONS_PORT_FLAG]: true, port: ch.port2 },
      }),
    );

    const batchBefore = pass.itemBatches.length;
    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(key, {
        history: 'not-an-object' as unknown as LoreRingHistoryRenderSpec,
        items: [makeItem('site:dup:0')],
        decodedConcepts: ['water'],
        reducedMotion: false,
      });
    });
    // Exactly one delivery (no duplicate listener) and invalid primitive history ignored -> null.
    expect(pass.itemBatches.length).toBe(batchBefore + 1);
    expect(pass.historyCalls.at(-1)).toBeNull();

    // Malformed ring/passes still invoke baseHooks without throwing.
    expect(() => hooks.onRing?.(null as unknown as typeof spec)).not.toThrow();
    expect(() =>
      hooks.onPasses?.(null as unknown as readonly RenderPass[], null as unknown as typeof spec),
    ).not.toThrow();
    expect(baseRing).toHaveBeenCalledTimes(1);
    expect(basePasses).toHaveBeenCalledTimes(2);

    sender.close();
  });

  it('caps oversized MessagePort batches, drops invalid/NaN items, and enforces Object.hasOwn on port payloads (v2)', async () => {
    expect(MAX_LORE_BRIDGE_ITEMS).toBe(256);
    expect(MAX_LORE_BRIDGE_CONCEPTS).toBe(24);
    expect(MAX_LORE_BRIDGE_ITEM_CONCEPTS).toBe(16);

    // Prototype-inherited port flag must be rejected.
    const ch = new MessageChannel();
    const inheritedPortMsg = Object.create({
      [LORE_INSCRIPTIONS_PORT_FLAG]: true,
      port: ch.port2,
    });
    expect(isLoreInscriptionsPortMessage(inheritedPortMsg)).toBe(false);

    const scope = new EventTarget();
    const hooks = attachLoreInscriptionsRenderBridge(scope as unknown as WorkerScope);
    const spec = ringSpecFromName('amber-reach', { ringClass: 'ringlet' }).spec;
    const key = ringKey(spec);
    const pass = makeFakePass();
    hooks.onPasses?.([pass], spec);

    const sender = createLoreInscriptionsSender(ch.port1);
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { [LORE_INSCRIPTIONS_PORT_FLAG]: true, port: ch.port2 },
      }),
    );

    const oversized: LoreInscriptionRenderItem[] = [
      // Malformed item with NaN position -> dropped!
      {
        siteId: 'bad-nan',
        pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
        concepts: ['water'],
      },
      // Malformed item with invalid concepts -> dropped!
      {
        siteId: 'bad-concepts',
        pos: { ts0: 1, s: 2, u: 3, h: 4 },
        concepts: ['not-a-concept' as LoreConceptId],
      },
    ];
    for (let i = 0; i < MAX_LORE_BRIDGE_ITEMS + 30; i++) {
      oversized.push(makeItem(`site:cap:${i}`));
    }

    await sendAndWaitPortMessage(ch.port2, () => {
      sender.send(key, {
        items: oversized,
        decodedConcepts: ['water', 'water', 'invalid-concept' as LoreConceptId, 'station'],
        reducedMotion: false,
      });
    });

    const deliveredItems = pass.itemBatches.at(-1) ?? [];
    expect(deliveredItems).toHaveLength(MAX_LORE_BRIDGE_ITEMS);
    expect(deliveredItems[0]?.siteId).toBe('site:cap:0');
    expect(pass.decodedCalls.at(-1)).toEqual(['water', 'station']);

    sender.close();
  });
});
