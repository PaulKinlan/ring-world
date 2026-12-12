import { describe, expect, it } from 'vitest';
import { GPU_HELP_ID } from '../gpu-help/panel.ts';
import type { CompatProbeResult } from './probe.ts';
import {
  COMPAT_EVENT,
  COMPAT_NOTE_ATTR,
  COMPAT_NOTE_TEXT,
  COMPAT_ONLY_METRIC,
  COMPAT_PANEL_ID,
  type CompatDoc,
  watchCompat,
} from './watch.ts';

const COMPAT_ONLY: CompatProbeResult = {
  found: true,
  compatOnly: true,
  core: false,
  info: { vendor: 'acme', architecture: 'gles', device: '0x1', description: 'Acme GL ES 3.1' },
  limits: { maxTextureDimension2D: 4096 },
};
const NOTHING: CompatProbeResult = {
  found: false,
  compatOnly: false,
  core: false,
  info: {},
  limits: {},
};

/** A tiny stand-in for the help panel and the document around it. */
function fakeDoc(panel?: { category: string; reason?: string }) {
  const notes: { text: string; attr: string }[] = [];
  let observer: (() => void) | undefined;
  let hasPanel = false;
  let category = '';
  let reason = '';
  const doc: CompatDoc = {
    panel() {
      if (!hasPanel) return null;
      return {
        category,
        reason,
        hasNote: () => notes.length > 0,
        addNote: (text, attr) => notes.push({ text, attr }),
      };
    },
    observe(cb) {
      observer = cb;
      return () => {
        observer = undefined;
      };
    },
  };
  const show = (p: { category: string; reason?: string }) => {
    hasPanel = true;
    category = p.category;
    reason = p.reason ?? '';
    notes.length = 0;
    observer?.();
  };
  if (panel) show(panel);
  return { doc, notes, show, observing: () => observer !== undefined };
}

function harness(
  result: CompatProbeResult | Error,
  panel?: { category: string; reason?: string },
  drawn?: Promise<unknown>,
) {
  const counts: [string, number][] = [];
  const events: [string, Record<string, unknown> | undefined][] = [];
  const handlers = new Map<string, (m: { reason: string }) => void>();
  let probes = 0;
  let listening = false;
  const d = fakeDoc(panel);
  const stop = watchCompat({
    obs: {
      count: (n, v) => counts.push([n, v]),
      event: (n, data) => events.push([n, data]),
    },
    render: {
      on(type, fn) {
        handlers.set(type, fn);
        listening = true;
        return () => {
          listening = false;
        };
      },
    },
    doc: d.doc,
    drawn,
    probe: async () => {
      probes++;
      if (result instanceof Error) throw result;
      return result;
    },
  });
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  return {
    counts,
    events,
    ...d,
    stop,
    settle,
    probes: () => probes,
    listening: () => listening,
    fatal: (reason: string) => handlers.get('fatal')?.({ reason }),
  };
}

describe('watchCompat', () => {
  it('looks for the help panel under the id the panel uses', () => {
    expect(COMPAT_PANEL_ID).toBe(GPU_HELP_ID);
  });

  it('a working renderer never triggers the probe', async () => {
    const h = harness(COMPAT_ONLY);
    await h.settle();
    expect(h.probes()).toBe(0);
    expect(h.counts).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.notes).toEqual([]);
  });

  it('failures that are not about the adapter never trigger the probe', async () => {
    const h = harness(COMPAT_ONLY);
    h.fatal('shader failed to compile');
    h.fatal('GPU device lost 4 times; last: unknown x');
    await h.settle();
    expect(h.probes()).toBe(0);
    expect(h.events).toEqual([]);
  });

  it('no adapter, and compatibility mode would work: metric, event and the help line', async () => {
    const h = harness(COMPAT_ONLY);
    h.fatal('no WebGPU adapter');
    await h.settle();
    expect(h.probes()).toBe(1);
    expect(h.counts).toEqual([[COMPAT_ONLY_METRIC, 1]]);
    expect(h.events).toEqual([
      [
        COMPAT_EVENT,
        {
          reason: 'no WebGPU adapter',
          category: 'no-adapter',
          found: true,
          compatOnly: true,
          core: false,
          vendor: 'acme',
          architecture: 'gles',
          device: '0x1',
          description: 'Acme GL ES 3.1',
          limits: '{"maxTextureDimension2D":4096}',
        },
      ],
    ]);
    // The panel is loaded a moment after the failure; the line is added when it appears.
    expect(h.notes).toEqual([]);
    h.show({ category: 'no-adapter' });
    expect(h.notes).toEqual([{ text: COMPAT_NOTE_TEXT, attr: COMPAT_NOTE_ATTR }]);
    expect(COMPAT_NOTE_TEXT).toBe(
      'Your machine can run a simpler kind of WebGPU. We do not support it yet.',
    );
  });

  it('a failed probe changes nothing on screen and counts nothing', async () => {
    const h = harness(NOTHING);
    h.fatal('no WebGPU adapter');
    await h.settle();
    h.show({ category: 'no-adapter' });
    expect(h.probes()).toBe(1);
    expect(h.counts).toEqual([]);
    expect(h.notes).toEqual([]);
    expect(h.observing()).toBe(false);
    // The answer "no" is still worth knowing, so the event is sent.
    expect(h.events).toEqual([
      [
        COMPAT_EVENT,
        {
          reason: 'no WebGPU adapter',
          category: 'no-adapter',
          found: false,
          compatOnly: false,
          core: false,
        },
      ],
    ]);
  });

  it('a probe that throws changes nothing', async () => {
    const h = harness(new Error('boom'));
    h.fatal('no WebGPU device');
    await h.settle();
    h.show({ category: 'device-create' });
    expect(h.counts).toEqual([]);
    expect(h.notes).toEqual([]);
    expect(h.events.length).toBe(1);
    expect(h.events[0]?.[1]).toMatchObject({ found: false, category: 'device-create' });
  });

  it('an adapter that can do full WebGPU after all is recorded but shows no line', async () => {
    const h = harness({ ...COMPAT_ONLY, compatOnly: false, core: true });
    h.fatal('no WebGPU adapter');
    await h.settle();
    h.show({ category: 'no-adapter' });
    expect(h.counts).toEqual([]);
    expect(h.notes).toEqual([]);
    expect(h.events[0]?.[1]).toMatchObject({ found: true, core: true, compatOnly: false });
  });

  it('probes once however many failures arrive, and re-adds the line to a new panel', async () => {
    const h = harness(COMPAT_ONLY);
    h.fatal('no WebGPU adapter');
    h.fatal('no WebGPU adapter');
    await h.settle();
    h.fatal('no WebGPU device');
    await h.settle();
    expect(h.probes()).toBe(1);
    expect(h.counts.length).toBe(1);
    h.show({ category: 'no-adapter' });
    h.show({ category: 'no-adapter' });
    expect(h.notes.length).toBe(1);
  });

  it('started after the failure: reads it from the help panel already on the page', async () => {
    const h = harness(COMPAT_ONLY, { category: 'no-adapter', reason: 'no WebGPU adapter' });
    await h.settle();
    expect(h.probes()).toBe(1);
    expect(h.events[0]?.[1]).toMatchObject({ reason: 'no WebGPU adapter', compatOnly: true });
    expect(h.notes.length).toBe(1);
  });

  it('started between the failure and the panel: probes when the panel appears', async () => {
    const h = harness(COMPAT_ONLY);
    h.show({ category: 'no-adapter', reason: 'no WebGPU adapter' });
    await h.settle();
    expect(h.probes()).toBe(1);
    expect(h.counts).toEqual([[COMPAT_ONLY_METRIC, 1]]);
    expect(h.notes.length).toBe(1);
  });

  it('a panel for some other failure does not trigger the probe', async () => {
    const h = harness(COMPAT_ONLY, { category: 'other', reason: 'shader failed to compile' });
    await h.settle();
    expect(h.probes()).toBe(0);
  });

  it('once the renderer has drawn, the page is no longer watched', async () => {
    const h = harness(COMPAT_ONLY, undefined, Promise.resolve(1234));
    expect(h.observing()).toBe(true);
    await h.settle();
    expect(h.observing()).toBe(false);
    // A later adapter-missing fatal still arrives as a message.
    h.fatal('no WebGPU adapter');
    await h.settle();
    expect(h.probes()).toBe(1);
    h.show({ category: 'no-adapter' });
    expect(h.notes.length).toBe(1);
  });

  it('does not count post-device-loss recreate failure as a compat probe (#5315)', async () => {
    const h = harness(COMPAT_ONLY, undefined, Promise.resolve(1234));
    await h.settle();
    h.fatal('GPU device could not be recreated: no WebGPU adapter');
    await h.settle();
    expect(h.probes()).toBe(0);
    expect(h.counts).toEqual([]);
  });

  it('stop: no more listening, and a probe still in flight reports nothing', async () => {
    const h = harness(COMPAT_ONLY);
    h.fatal('no WebGPU adapter');
    h.stop();
    await h.settle();
    h.show({ category: 'no-adapter' });
    expect(h.listening()).toBe(false);
    expect(h.observing()).toBe(false);
    expect(h.counts).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.notes).toEqual([]);
  });
});
