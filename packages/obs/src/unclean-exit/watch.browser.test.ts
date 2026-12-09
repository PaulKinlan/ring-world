import type { ObsContext, ObsRecord } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { type Hub, startHub } from '../hub.ts';
import { initObs, stopObs } from '../recorder.ts';
import { MARKER_PREFIX, writeHeartbeatMarker } from './index.ts';

interface ChildHandle {
  records: ObsRecord[];
  flush(): ObsRecord[];
  stop(): void;
}

type ChildWindow = Window & { __uncleanChild?: ChildHandle };

function clearMarkers(): void {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(MARKER_PREFIX)) keys.push(k);
  }
  for (const k of keys) localStorage.removeItem(k);
}

async function until<T>(fn: () => T | undefined, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
}

async function openChildPage(params: {
  session: string;
  address?: string;
  tabId: string;
  mode?: 'normal' | 'crash';
}): Promise<{ iframe: HTMLIFrameElement; child: ChildHandle }> {
  const url = new URL('./fixtures/child.html', import.meta.url);
  url.searchParams.set('session', params.session);
  url.searchParams.set('tabId', params.tabId);
  if (params.address) url.searchParams.set('address', params.address);
  if (params.mode) url.searchParams.set('mode', params.mode);

  const ready = new Promise<void>((resolve) => {
    const onMsg = (ev: MessageEvent) => {
      if (
        ev.data &&
        typeof ev.data === 'object' &&
        ev.data.type === 'unclean-child-ready' &&
        ev.data.tabId === params.tabId
      ) {
        window.removeEventListener('message', onMsg);
        resolve();
      }
    };
    window.addEventListener('message', onMsg);
  });

  const iframe = document.createElement('iframe');
  iframe.src = url.href;
  document.body.appendChild(iframe);
  await ready;

  const child = (iframe.contentWindow as ChildWindow).__uncleanChild;
  if (!child) throw new Error('child page did not expose __uncleanChild');
  return { iframe, child };
}

const frames: HTMLIFrameElement[] = [];
let activeHub: Hub | undefined;

afterEach(() => {
  while (frames.length > 0) {
    const f = frames.pop();
    try {
      (f?.contentWindow as ChildWindow | null)?.__uncleanChild?.stop();
    } catch {
      // Frame may already be detached.
    }
    f?.remove();
  }
  activeHub?.stop();
  activeHub = undefined;
  stopObs();
  clearMarkers();
});

describe('watchUncleanExit in a real browser', () => {
  it('detects a child browsing context terminated without pagehide when reopened', async () => {
    clearMarkers();

    // Child 1 runs its own Hub, timer, and watchUncleanExit inside its own browsing context.
    const page1 = await openChildPage({
      session: 'crashed-session',
      address: 'seed:00000000000000cc/kalo/40,50',
      tabId: 'crashed-tab',
      mode: 'crash',
    });
    expect(localStorage.getItem(`${MARKER_PREFIX}crashed-tab`)).not.toBeNull();
    await new Promise((r) => setTimeout(r, 40));

    // Removing the iframe terminates Child 1's JS realm, timers, and Web Lock without firing pagehide.
    page1.iframe.remove();
    expect(localStorage.getItem(`${MARKER_PREFIX}crashed-tab`)).not.toBeNull();

    // Child 2 opens as a fresh page and immediately reports Child 1's unclean exit.
    const page2 = await openChildPage({
      session: 'reopened-session',
      tabId: 'reopened-tab',
      mode: 'normal',
    });
    frames.push(page2.iframe);

    const ev = await until(() => {
      const hits = page2.child.flush();
      return hits[0];
    });
    expect(ev.k === 'event' && ev.d).toMatchObject({
      session: 'crashed-session',
      address: 'seed:00000000000000cc/kalo/40,50',
      at: expect.any(Number),
    });
    expect(localStorage.getItem(`${MARKER_PREFIX}crashed-tab`)).toBeNull();
  });

  it('produces no record after a normal close that fires pagehide', async () => {
    clearMarkers();

    const page1 = await openChildPage({
      session: 'clean-session',
      tabId: 'clean-tab',
      mode: 'normal',
    });
    expect(localStorage.getItem(`${MARKER_PREFIX}clean-tab`)).not.toBeNull();

    // Normal removal fires a real browser `pagehide` inside Child 1, clearing its marker.
    page1.iframe.remove();
    expect(localStorage.getItem(`${MARKER_PREFIX}clean-tab`)).toBeNull();

    const page2 = await openChildPage({
      session: 'next-session',
      tabId: 'next-tab',
      mode: 'normal',
    });
    frames.push(page2.iframe);
    await new Promise((r) => setTimeout(r, 60));

    expect(page2.child.flush()).toEqual([]);
  });

  it('does not falsely report a live sibling browsing context holding its Web Lock', async () => {
    clearMarkers();

    const page1 = await openChildPage({
      session: 'sibling-live',
      tabId: 'live-sibling',
      mode: 'normal',
    });
    frames.push(page1.iframe);
    await new Promise((r) => setTimeout(r, 40));

    const page2 = await openChildPage({
      session: 'second-session',
      tabId: 'second-tab',
      mode: 'normal',
    });
    frames.push(page2.iframe);
    await new Promise((r) => setTimeout(r, 80));

    expect(page2.child.flush()).toEqual([]);
    expect(localStorage.getItem(`${MARKER_PREFIX}live-sibling`)).not.toBeNull();
  });

  it('heartbeat stays well under the 0.05 ms per second budget', async () => {
    clearMarkers();
    initObs({ thread: 'main', dev: false });
    const ctx: ObsContext = {
      build: 'test',
      gen: '1-dev',
      address: 'seed:00000000000000ff/tavu/10,20',
      quality: 'high',
      gpu: 'test',
      session: 'perf-session',
    };
    const hub = startHub({
      endpoint: '/_/obs',
      ctx,
      ports: [],
      flushMs: 60_000,
      telemetry: false,
      observePage: false,
    });
    activeHub = hub;

    const key = `${MARKER_PREFIX}perf-tab`;
    const trackedMem = { 'mem.ua.bytes': 64_000_000 };

    // Measure 200 real heartbeat marker writes (memory snapshot + JSON + localStorage.setItem).
    const iters = 200;
    let seq = 0;
    const m = await measureBudget(() => {
      for (let i = 0; i < iters; i++) {
        writeHeartbeatMarker(
          localStorage,
          key,
          hub.ctx.session,
          hub.ctx.address,
          1_700_000_000_000 + seq++ * 1000,
          trackedMem,
        );
      }
    });
    const msPerBeat = m.ms / iters;
    const normalisedMsPerBeat = m.normalisedMs / iters;
    console.info(
      `unclean-exit heartbeat: ${msPerBeat.toFixed(4)} ms/s raw, ${normalisedMsPerBeat.toFixed(4)} ms/s norm (factor ${m.runnerFactor.toFixed(2)}x, budget 0.05 ms/s)`,
    );
    // AGENTS.md rule 9: assert at 10x budget (0.5 ms) in CI tests; real budget is 0.05 ms/s.
    expect(normalisedMsPerBeat).toBeLessThan(0.5);
  });
});
