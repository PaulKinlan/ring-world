import { gpuPassMetric, PROTOCOL_VERSION } from '@arcward/core';
import type { Sink } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import {
  buildGpuBudgetRows,
  formatDistanceM,
  formatProbeReadout,
  mountShaderDebugOverlay,
  shouldIgnoreShaderDebugKey,
} from './shader-debug-overlay.ts';

describe('shader-debug-overlay formatting, GPU budget rows & keyboard guards (#265)', () => {
  it('handles negative/non-finite distances and degenerate normals safely', () => {
    expect(formatDistanceM(Number.NaN)).toBe('sky (inf)');
    expect(formatDistanceM(-12)).toBe('sky (inf)');
    expect(formatDistanceM(4.2)).toBe('4.20 m');
    expect(formatDistanceM(2500)).toBe('2.50 km');

    expect(
      formatProbeReadout({
        normX: 0.5,
        normY: 0.5,
        depth: Number.NaN,
        distanceM: 0,
        worldPos: null,
        normal: null,
      }),
    ).toEqual({
      pixel: '0.500, 0.500',
      depth: '0.000000 (sky)',
      distance: 'sky (inf)',
      worldPos: '—',
      normal: '—',
    });

    const rows = buildGpuBudgetRows(
      new Map([
        ['sky', { p50: 0.5, p95: 0.8 }],
        ['terrain', { p50: Number.NaN, p95: -1 }],
      ]),
      Number.NaN,
    );
    expect(rows.find((r) => r.pass === 'sky')?.status).toBe('ok');
    expect(rows.find((r) => r.pass === 'terrain')?.status).toBe('pending');
  });

  it('guards IME composition, Shadow DOM inputs, and visible [aria-modal="true"] while working in Clean View', () => {
    const baseEv = (
      over: Partial<KeyboardEvent> & { composedPath?: () => EventTarget[] } = {},
    ) => ({
      key: '1',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target: null,
      ...over,
    });
    const fakeDoc = (opts: { ariaModal?: boolean; clean?: boolean } = {}) => ({
      activeElement: null,
      documentElement: {
        classList: { contains: (c: string) => Boolean(opts.clean && c === 'aw-clean') },
      },
      querySelector: (sel: string) =>
        sel === '[aria-modal="true"]:not([hidden])' && opts.ariaModal ? ({} as Element) : null,
    });

    expect(shouldIgnoreShaderDebugKey(baseEv(), fakeDoc())).toBe(false);
    expect(shouldIgnoreShaderDebugKey(baseEv({ isComposing: true }), fakeDoc())).toBe(true);
    expect(
      shouldIgnoreShaderDebugKey(
        baseEv({
          composedPath: () => [{ tagName: 'INPUT', type: 'text' } as unknown as EventTarget],
        }),
        fakeDoc(),
      ),
    ).toBe(true);
    expect(shouldIgnoreShaderDebugKey(baseEv(), fakeDoc({ ariaModal: true }))).toBe(true);
    expect(shouldIgnoreShaderDebugKey(baseEv(), fakeDoc({ clean: true }))).toBe(false);
  });
});

describe('mountShaderDebugOverlay lifecycle & fault isolation', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = origWin;
  });

  it('filters non-finite GPU histograms, survives exitPointerLock/cleanup throws, and caps extra passes', () => {
    const winTarget = new EventTarget();
    const sent: unknown[] = [];
    const sinks = new Set<Sink>();
    const makeEl = () => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Array<(ev: unknown) => void>>();
      const el = {
        type: '',
        min: '',
        max: '',
        value: '',
        title: '',
        hidden: false,
        textContent: '',
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        removed: false,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        addEventListener: (t: string, fn: (ev: unknown) => void) => {
          const list = listeners.get(t) ?? [];
          list.push(fn);
          listeners.set(t, list);
        },
        click: () => {
          for (const fn of listeners.get('click') ?? []) fn({ stopPropagation: () => {} });
        },
        append: () => {},
        remove: () => {
          el.removed = true;
        },
      };
      return el;
    };
    const doc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { append: () => {} },
      querySelector: () => null,
      createElement: () => makeEl(),
    };
    globalThis.document = doc as unknown as Document;
    globalThis.window = winTarget as unknown as Window & typeof globalThis;

    const app = {
      exitPointerLock: () => {
        throw new Error('pointer lock disabled');
      },
      render: {
        send: (msg: unknown) => sent.push(msg),
        on: () => () => {
          throw new Error('offProbe threw');
        },
      },
      hub: {
        addSink: (s: Sink) => sinks.add(s),
        removeSink: (s: Sink) => sinks.delete(s),
      },
    } as unknown as App;

    const stop = mountShaderDebugOverlay({ app });
    expect(sinks.size).toBe(1);

    // Trigger Probe hotkey: survives throwing exitPointerLock and sends initial center probe.
    winTarget.dispatchEvent(Object.assign(new Event('keydown'), { key: 'p' }));
    expect(sent).toContainEqual({
      v: PROTOCOL_VERSION,
      type: 'probeShaderDebug',
      normX: 0.5,
      normY: 0.5,
    });

    // Reject non-finite GPU histograms safely.
    const sink = [...sinks][0];
    sink?.write(
      [
        {
          k: 'hist',
          n: gpuPassMetric('sky'),
          th: 'render',
          t: 0,
          count: 1,
          p50: Number.NaN,
          p95: Number.POSITIVE_INFINITY,
          p99: 0,
          max: 0,
        },
      ],
      {} as Parameters<Sink['write']>[1],
    );

    expect(() => stop()).not.toThrow();
    expect(sinks.size).toBe(0);
    // Double stop and post-stop hotkey are clean no-ops.
    const countAfterStop = sent.length;
    winTarget.dispatchEvent(Object.assign(new Event('keydown'), { key: '2' }));
    expect(sent).toHaveLength(countAfterStop);
  });

  it('hardens nullish/malformed probes, maps, IME 229, deep composedPath, headless mounts, and throwing hosts', () => {
    // Nullish/non-iterable probe payloads and non-Map samples never throw.
    expect(formatProbeReadout(null as unknown as Parameters<typeof formatProbeReadout>[0])).toEqual(
      {
        pixel: '—, —',
        depth: '0.000000 (sky)',
        distance: 'sky (inf)',
        worldPos: '—',
        normal: '—',
      },
    );
    expect(
      formatProbeReadout({
        normX: -0,
        normY: -0,
        depth: 0.5,
        distanceM: -0,
        worldPos: 'bad' as unknown as [number, number, number],
        normal: 'bad' as unknown as [number, number, number],
      }),
    ).toEqual({
      pixel: '0.000, 0.000',
      depth: '0.000000 (sky)',
      distance: 'sky (inf)',
      worldPos: '—',
      normal: '—',
    });
    expect(formatDistanceM(-0)).toBe('0.00 m');

    const badRows = buildGpuBudgetRows(null as unknown as Parameters<typeof buildGpuBudgetRows>[0]);
    expect(badRows.every((r) => r.status === 'pending')).toBe(true);
    const negP50Rows = buildGpuBudgetRows(new Map([['sky', { p50: -0.1, p95: 0.5 }]]));
    expect(negP50Rows.find((r) => r.pass === 'sky')?.status).toBe('pending');

    // Keyboard guard handles nullish event, IME keyCode === 229, deep composedPath, and throwing querySelector.
    expect(
      shouldIgnoreShaderDebugKey(
        null as unknown as Parameters<typeof shouldIgnoreShaderDebugKey>[0],
      ),
    ).toBe(true);
    expect(
      shouldIgnoreShaderDebugKey(
        {
          key: '1',
          defaultPrevented: false,
          repeat: false,
          keyCode: 229,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        },
        { activeElement: null, querySelector: () => null },
      ),
    ).toBe(true);
    expect(
      shouldIgnoreShaderDebugKey(
        {
          key: '1',
          defaultPrevented: false,
          repeat: false,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
          composedPath: () => [
            { tagName: 'DIV' } as unknown as EventTarget,
            { tagName: 'TEXTAREA' } as unknown as EventTarget,
          ],
        },
        { activeElement: null, querySelector: () => null },
      ),
    ).toBe(true);
    expect(
      shouldIgnoreShaderDebugKey(
        {
          key: '1',
          defaultPrevented: false,
          repeat: false,
          metaKey: false,
          ctrlKey: false,
          altKey: false,
          shiftKey: false,
          target: null,
        },
        {
          activeElement: null,
          querySelector: () => {
            throw new Error('broken selector');
          },
        },
      ),
    ).toBe(true);

    // Nullish/array options or headless environments return a clean no-op disposer.
    const stopNull = mountShaderDebugOverlay(
      null as unknown as Parameters<typeof mountShaderDebugOverlay>[0],
    );
    expect(() => stopNull()).not.toThrow();
    const stopArr = mountShaderDebugOverlay(
      [] as unknown as Parameters<typeof mountShaderDebugOverlay>[0],
    );
    expect(() => stopArr()).not.toThrow();
  });
});
