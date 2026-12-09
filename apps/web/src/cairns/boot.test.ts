import { emptyViewState, type ViewState } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import { SIGNAL_CAIRNS_EVENT, SIGNAL_CAIRNS_READY_EVENT } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import signalCairnsFlag from '../flags/signal-cairns.ts';

class FakeDoc extends EventTarget {
  querySelector(): null {
    return null;
  }
}

class FakeWin extends EventTarget {
  readonly location: { search: string; origin: string };
  constructor(search: string) {
    super();
    this.location = { search, origin: 'https://arcward.test' };
  }
}

describe('cairns boot integration (#959)', () => {
  const g = globalThis as { document?: unknown; window?: unknown };
  const origDoc = g.document;
  const origWin = g.window;

  afterEach(() => {
    g.document = origDoc;
    g.window = origWin;
  });

  it('preserves ?cairn= from configure(opts) after location.search drops it, replays on READY, and clears arrival on ring swap', async () => {
    const doc = new FakeDoc();
    const win = new FakeWin('?flags=signal-cairns');
    g.document = doc;
    g.window = win;

    const events: Array<{
      active?: boolean;
      arrivalPreview?: { kind: string; label: string } | null;
      readView?: ((out: ViewState) => boolean) | null;
    }> = [];
    doc.addEventListener(SIGNAL_CAIRNS_EVENT, (ev) => {
      events.push((ev as CustomEvent).detail);
    });

    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const spec = ringSpecFromName('amber-hollow').spec;
    const app = {
      spec,
      address: {
        ring: 'amber-hollow',
        sector: 'basne-gen',
        x: 0,
        y: 0,
        overrides: {},
        flags: ['signal-cairns'],
      },
      readLiveView: () => null,
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
      sim: {
        on: () => () => {},
      },
    } as unknown as App;

    // 1. configure() runs before startApp() replaceState strips ?cairn= from window.location.search.
    signalCairnsFlag.configure?.({
      location: { search: '?flags=signal-cairns&cairn=beacon.0000' } as Location,
    } as never);

    const stop = signalCairnsFlag.apply?.(app);
    expect(typeof stop).toBe('function');

    try {
      await vi.waitFor(() => {
        expect(events.length).toBeGreaterThanOrEqual(1);
      });
      expect(events.at(-1)).toMatchObject({
        active: true,
        arrivalPreview: { kind: 'beacon' },
      });

      // 2. Late UI mount dispatches SIGNAL_CAIRNS_READY_EVENT and receives an immediate replay
      // including the standalone readView callback (#988).
      const beforeReady = events.length;
      doc.dispatchEvent(new CustomEvent(SIGNAL_CAIRNS_READY_EVENT));
      expect(events.length).toBeGreaterThan(beforeReady);
      expect(events.at(-1)?.arrivalPreview?.kind).toBe('beacon');
      const replayReadView = events.at(-1)?.readView;
      expect(typeof replayReadView).toBe('function');

      // 3. Hot-swapping rings clears the stale arrival banner cleanly and populates fallback pose.
      const swapSpec = ringSpecFromName('bishop').spec;
      for (const listener of ringListeners) {
        listener({
          spec: swapSpec,
          address: {
            ring: 'bishop',
            overrides: {},
            flags: ['signal-cairns'],
          },
          spawn: { ts0: 0, s: 0, u: 0, h: 2 },
          look: [0.3, -0.1],
          timeS: 0,
          mode: 'walk',
          fromClass: 'great',
          toClass: 'bishop',
          keepView: false,
        });
      }
      await vi.waitFor(() => {
        expect(events.at(-1)?.arrivalPreview ?? null).toBeNull();
      });

      const viewOut = emptyViewState();
      expect(replayReadView?.(viewOut)).toBe(true);
      expect(viewOut.h).toBe(2);
      expect(viewOut.yaw).toBeCloseTo(0.3, 6);
      expect(viewOut.pitch).toBeCloseTo(-0.1, 6);
      expect(viewOut.fovRad).toBe(DEFAULT_FOV_RAD);

      stop?.();
      expect(events.at(-1)?.active).toBe(false);
      expect(events.at(-1)?.readView).toBeNull();
      expect(replayReadView?.(viewOut)).toBe(false);
    } finally {
      stop?.();
    }
  });
});
