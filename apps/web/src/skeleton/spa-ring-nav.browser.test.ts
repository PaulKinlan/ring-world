import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppRingUpdate } from '../app.ts';
import { buildRing } from '../world.ts';
import {
  navigateRingUrl,
  SPA_RING_VIEW_TRANSITION_STYLE_ID,
  type SpaLocationLike,
  type SpaNavAppLike,
  type SpaWindowLike,
} from './spa-ring-nav.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(pred: () => boolean, maxWaitMs = 1500): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (!pred() && Date.now() < deadline) {
    await sleep(16);
  }
  return pred();
}

function createBrowserHarness(initialPath = '/r/amber-hollow') {
  const origin = window.location.origin;
  let href = `${origin}${initialPath}`;
  const updates: AppRingUpdate[] = [];
  const location: SpaLocationLike = {
    get href() {
      return href;
    },
    origin,
    get pathname() {
      return new URL(href).pathname;
    },
    get search() {
      return new URL(href).search;
    },
    get hash() {
      return new URL(href).hash;
    },
    assign: vi.fn(),
    reload: vi.fn(),
  };
  const win: SpaWindowLike = {
    location,
    document,
    history: {
      state: null,
      pushState(_s: unknown, _t: string, url?: string | URL | null) {
        href = new URL(String(url ?? '/'), origin).href;
      },
    },
    matchMedia: window.matchMedia.bind(window),
  };
  const initialSpec = buildRing('amber-hollow', {}).spec;
  const app: SpaNavAppLike = {
    address: { ring: 'amber-hollow', overrides: {}, flags: [] },
    flags: [],
    spec: initialSpec,
    hub: null as unknown as SpaNavAppLike['hub'],
    updateRing(next: AppRingUpdate) {
      updates.push(next);
      (app as { spec: typeof next.spec }).spec = next.spec;
      (app as { address: typeof next.address }).address = next.address;
    },
    readCurrentView: () => null,
  };
  return { app, win, updates };
}

afterEach(() => {
  document.documentElement.classList.remove('aw-clean', 'aw-reduced-motion');
  document.body.classList.remove('aw-clean', 'aw-reduced-motion');
  document.documentElement.removeAttribute('data-aw-vt');
  document.getElementById(SPA_RING_VIEW_TRANSITION_STYLE_ID)?.remove();
});

describe('spa-ring-nav real Chromium View Transitions (#6625)', () => {
  it('runs native document.startViewTransition on solo /r/* swaps and cleans up data-aw-vt', async () => {
    const h = createBrowserHarness('/r/amber-hollow');
    const outcome = navigateRingUrl('/r/velvet-ridge?terrainVersion=2', {
      app: h.app,
      win: h.win,
    });
    expect(outcome).toBe('spa');

    const applied = await waitUntil(() => h.updates.length === 1);
    expect(applied).toBe(true);
    expect(h.updates[0]?.address.ring).toBe('velvet-ridge');
    expect(h.updates[0]?.spec.terrainVersion).toBe(2);

    if (typeof document.startViewTransition === 'function') {
      expect(document.getElementById(SPA_RING_VIEW_TRANSITION_STYLE_ID)).not.toBeNull();
    }
    const cleaned = await waitUntil(() => !document.documentElement.hasAttribute('data-aw-vt'));
    expect(cleaned).toBe(true);
  });

  it('bypasses native startViewTransition synchronously under Clean View and Reduced Motion', () => {
    const startSpy =
      typeof document.startViewTransition === 'function'
        ? vi.spyOn(document, 'startViewTransition')
        : null;

    document.documentElement.classList.add('aw-clean');
    const h1 = createBrowserHarness('/r/amber-hollow');
    expect(navigateRingUrl('/r/dawn-arc', { app: h1.app, win: h1.win })).toBe('spa');
    expect(h1.updates).toHaveLength(1);
    expect(h1.updates[0]?.address.ring).toBe('dawn-arc');
    if (startSpy) expect(startSpy).not.toHaveBeenCalled();
    document.documentElement.classList.remove('aw-clean');

    document.documentElement.classList.add('aw-reduced-motion');
    const h2 = createBrowserHarness('/r/amber-hollow');
    expect(navigateRingUrl('/r/solace-crest', { app: h2.app, win: h2.win })).toBe('spa');
    expect(h2.updates).toHaveLength(1);
    expect(h2.updates[0]?.address.ring).toBe('solace-crest');
    if (startSpy) expect(startSpy).not.toHaveBeenCalled();

    startSpy?.mockRestore();
  });
});
