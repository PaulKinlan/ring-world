import type { ObsContext, ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { type Hub, startHub } from '../hub.ts';
import { initObs, stopObs } from '../recorder.ts';
import type { Sink } from '../sink.ts';
import { MARKER_PREFIX, watchUncleanExit, writeHeartbeatMarker } from './index.ts';

function clearMarkers(): void {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(MARKER_PREFIX)) keys.push(k);
  }
  for (const k of keys) localStorage.removeItem(k);
}

async function until<T>(fn: () => T | undefined, ms = 5000): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (performance.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

function makeBrowserHub(session: string, address = 'seed:00000000000000ff/tavu/10,20') {
  initObs({ thread: 'main', dev: false });
  const ctx: ObsContext = {
    build: 'test',
    gen: '1-dev',
    address,
    quality: 'high',
    gpu: 'test',
    session,
  };
  const records: ObsRecord[] = [];
  const sink: Sink = {
    name: 'memory',
    write(rs) {
      records.push(...rs);
    },
  };
  const hub = startHub({
    endpoint: '/_/obs',
    ctx,
    ports: [],
    flushMs: 60_000,
    telemetry: false,
    observePage: false,
  });
  hub.addSink(sink);
  return { hub, records };
}

function spawnSameOriginFrame(): HTMLIFrameElement {
  const iframe = document.createElement('iframe');
  iframe.src = 'about:blank';
  document.body.appendChild(iframe);
  return iframe;
}

const cleanups: Array<() => void> = [];
let activeHub: Hub | undefined;

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  activeHub?.stop();
  activeHub = undefined;
  stopObs();
  clearMarkers();
});

describe('watchUncleanExit in a real browser', () => {
  it('detects a tab killed without pagehide on reopen (real localStorage + Web Locks)', async () => {
    clearMarkers();

    // Session 1 runs in a real same-origin browsing context, acquires a real Web Lock on that
    // context's navigator.locks, and writes its marker into localStorage. Using a detached
    // EventTarget means removing the iframe destroys the browsing context (releasing its
    // Web Lock immediately, just like a tab crash) without firing `pagehide`.
    const frame1 = spawnSameOriginFrame();
    const win1 = frame1.contentWindow as Window & typeof globalThis;
    const { hub: hub1 } = makeBrowserHub('crashed-session', 'seed:00000000000000cc/kalo/40,50');
    const crashTarget = new EventTarget();
    const stop1 = watchUncleanExit(hub1, {
      storage: win1.localStorage,
      target: crashTarget,
      locks: win1.navigator.locks,
      intervalMs: 60_000,
      tabId: 'crashed-tab',
    });
    cleanups.push(stop1);

    // Wait until frame1 actually holds its Web Lock.
    await until(() => (localStorage.getItem(`${MARKER_PREFIX}crashed-tab`) ? true : undefined));
    await new Promise((r) => setTimeout(r, 30));

    // Kill frame1 without firing pagehide (analogous to page.crash / OOM kill).
    frame1.remove();
    hub1.stop();
    stopObs();

    // Marker remains behind in localStorage after the unclean kill.
    expect(localStorage.getItem(`${MARKER_PREFIX}crashed-tab`)).not.toBeNull();

    // Session 2 opens and starts watchUncleanExit: detects the dead lock and reports the crash.
    const { hub: hub2, records } = makeBrowserHub('reopened-session');
    activeHub = hub2;
    const stop2 = watchUncleanExit(hub2, { tabId: 'reopened-tab' });
    cleanups.push(stop2);

    const ev = await until(() => {
      hub2.flush();
      return records.find((r) => r.k === 'event' && r.n === 'session.unclean-exit');
    });
    expect(ev.k === 'event' && ev.d).toMatchObject({
      session: 'crashed-session',
      address: 'seed:00000000000000cc/kalo/40,50',
      at: expect.any(Number),
    });
    expect(localStorage.getItem(`${MARKER_PREFIX}crashed-tab`)).toBeNull();
  });

  it('produces no record after a normal close/reload that fires pagehide', async () => {
    clearMarkers();

    const frame1 = spawnSameOriginFrame();
    const win1 = frame1.contentWindow as Window & typeof globalThis;
    const { hub: hub1 } = makeBrowserHub('clean-session');
    const stop1 = watchUncleanExit(hub1, {
      storage: win1.localStorage,
      target: win1,
      locks: win1.navigator.locks,
      intervalMs: 60_000,
      tabId: 'clean-tab',
    });
    cleanups.push(stop1);
    expect(localStorage.getItem(`${MARKER_PREFIX}clean-tab`)).not.toBeNull();

    // Removing the iframe fires a real browser `pagehide` on `win1`.
    frame1.remove();
    hub1.stop();
    stopObs();

    expect(localStorage.getItem(`${MARKER_PREFIX}clean-tab`)).toBeNull();

    const { hub: hub2, records } = makeBrowserHub('next-session');
    activeHub = hub2;
    const stop2 = watchUncleanExit(hub2, { tabId: 'next-tab' });
    cleanups.push(stop2);
    await new Promise((r) => setTimeout(r, 50));
    hub2.flush();

    expect(records.filter((r) => r.k === 'event' && r.n === 'session.unclean-exit')).toEqual([]);
  });

  it('does not falsely report a live sibling browsing context holding its Web Lock', async () => {
    clearMarkers();

    const frame1 = spawnSameOriginFrame();
    cleanups.push(() => frame1.remove());
    const win1 = frame1.contentWindow as Window & typeof globalThis;

    // Acquire a real Web Lock in frame1's browsing context and write a matching marker.
    let releaseSibling: (() => void) | undefined;
    let lockHeld = false;
    void win1.navigator.locks.request(`${MARKER_PREFIX}live-sibling`, () => {
      lockHeld = true;
      return new Promise<void>((resolve) => {
        releaseSibling = resolve;
      });
    });
    cleanups.push(() => releaseSibling?.());
    await until(() => (lockHeld ? true : undefined));

    localStorage.setItem(
      `${MARKER_PREFIX}live-sibling`,
      JSON.stringify({
        v: 1,
        session: 'sibling-live',
        address: 'seed:0000000000000011',
        at: Date.now(),
      }),
    );

    const { hub, records } = makeBrowserHub('second-session');
    activeHub = hub;
    const stop = watchUncleanExit(hub, { tabId: 'second-tab' });
    cleanups.push(stop);
    await new Promise((r) => setTimeout(r, 80));
    hub.flush();

    expect(records.filter((r) => r.k === 'event' && r.n === 'session.unclean-exit')).toEqual([]);
    expect(localStorage.getItem(`${MARKER_PREFIX}live-sibling`)).not.toBeNull();
  });

  it('heartbeat stays well under the 0.05 ms per second budget', () => {
    clearMarkers();
    const { hub } = makeBrowserHub('perf-session');
    activeHub = hub;
    const key = `${MARKER_PREFIX}perf-tab`;
    const trackedMem = { 'mem.ua.bytes': 64_000_000 };

    // Measure 200 real heartbeat marker writes (memory snapshot + JSON + localStorage.setItem).
    const iters = 200;
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) {
      writeHeartbeatMarker(
        localStorage,
        key,
        hub.ctx.session,
        hub.ctx.address,
        1_700_000_000_000 + i * 1000,
        trackedMem,
      );
    }
    const msPerBeat = (performance.now() - t0) / iters;
    console.info(`unclean-exit heartbeat: ${msPerBeat.toFixed(4)} ms/s (budget 0.05 ms/s)`);
    // AGENTS.md rule 9: assert at 10x budget (0.5 ms) in CI tests; real budget is 0.05 ms/s.
    expect(msPerBeat).toBeLessThan(0.5);
  });
});
