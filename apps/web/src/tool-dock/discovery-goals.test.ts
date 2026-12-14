// Unit tests for Discovery & Goals (`tool-dock/discovery-goals.ts`, #5375, #5977):
// - Pure `buildFlagEnableUrl`, `isFirstLapEligible`, & `resolveNextDiscoveryGoals` guardrails
// - Quiet 1-line `first-light:next` continuation prompt across small & great rings + ring switches
// - Built-in lazy in-page `waypoints` launch routing without full page reload
import type { RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  attachDiscoveryGoals,
  buildFlagEnableUrl,
  isFirstLapEligible,
  resolveNextDiscoveryGoals,
} from './discovery-goals.ts';

const smallSpec = ringSpecFromName('small-discovery-test', presets.small).spec;
const greatSpec = ringSpecFromName('great-discovery-test', presets.great).spec;

class FakeElement extends EventTarget {
  className = '';
  id = '';
  textContent = '';
  type = '';
  hidden = false;
  open = false;
  readonly style: Record<string, string> = {};
  readonly children: FakeElement[] = [];
  readonly attrs = new Map<string, string>();
  readonly classList = {
    contains: (c: string) => this.className.split(/\s+/).includes(c),
  };
  readonly tagName: string;
  parentNode: FakeElement | null = null;
  constructor(tagName: string) {
    super();
    this.tagName = tagName;
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) {
      n.parentNode = this;
      this.children.push(n);
    }
  }
  appendChild(n: FakeElement): FakeElement {
    n.parentNode = this;
    this.children.push(n);
    return n;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }
  click(): void {
    this.dispatchEvent(new Event('click'));
  }
  focus(): void {}
  querySelector(sel: string): FakeElement | null {
    const classMatch = sel.startsWith('.') ? sel.slice(1) : null;
    for (const ch of this.children) {
      if (classMatch && ch.className.split(/\s+/).includes(classMatch)) return ch;
      const deep = ch.querySelector(sel);
      if (deep) return deep;
    }
    return null;
  }
}

describe('tool-dock/discovery-goals (#5375)', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;

  afterEach(() => {
    vi.useRealTimers();
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = origWin;
  });

  it('guards buildFlagEnableUrl against invalid inputs & strips opt-outs', () => {
    expect(
      buildFlagEnableUrl('https://arcward.app/r/solace?flags=no-arch-telescope', 'arch-telescope'),
    ).toBe('/r/solace?flags=arch-telescope');
    expect(buildFlagEnableUrl('//evil.example/x', 'vista-hunts')).toBe('/x?flags=vista-hunts');
  });

  it('mounts 1-line post-first-light prompt only after first-light:next, opens Tools discovery, and dismisses cleanly', () => {
    vi.useFakeTimers();
    const docTarget = new EventTarget();
    const winTarget = new EventTarget();
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    const triggerClicks: number[] = [];
    const toolsTrigger = new FakeElement('button');
    toolsTrigger.className = 'aw-tooldock-open';
    toolsTrigger.addEventListener('click', () => triggerClicks.push(1));

    const fakeDoc = Object.assign(docTarget, {
      head,
      body,
      documentElement: new FakeElement('html'),
      createElement: (tag: string) => new FakeElement(tag),
      getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
      querySelector: (sel: string) => {
        if (sel.includes('aw-tooldock-open')) return toolsTrigger;
        return null;
      },
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = winTarget as unknown as Window & typeof globalThis;

    const handle = attachDiscoveryGoals({
      app: { spec: smallSpec } as unknown as App,
      hasActiveFlag: (f) => f === 'vista-hunts' || f === 'first-lap',
      promptTimeoutMs: 5000,
    });

    // Zero resting prompt prior to first-light:next.
    expect(body.children).toHaveLength(0);

    winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: {} }));
    expect(body.children).toHaveLength(1);
    const pill = body.children[0];
    expect(pill?.className).toBe('aw-fl-next');
    expect(pill?.children[0]?.textContent).toContain('Vista Hunt');
    expect(pill?.children[0]?.textContent).toContain('First Lap');

    // Clicking Explore goals removes the prompt and clicks the Tools trigger.
    pill?.querySelector('.aw-fl-next-btn')?.click();
    expect(body.children).toHaveLength(0);
    expect(triggerClicks).toHaveLength(1);

    // Re-emitting auto-hides past timeout.
    winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: {} }));
    expect(body.children).toHaveLength(1);
    vi.advanceTimersByTime(5100);
    expect(body.children).toHaveLength(0);

    // Clean view blocks the prompt entirely.
    fakeDoc.documentElement.className = 'aw-clean';
    winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: {} }));
    expect(body.children).toHaveLength(0);

    handle.stop();
  });

  it('matches first-lap/model.ts eligibility across small/great worlds and retains available goals (#5977)', () => {
    expect(isFirstLapEligible(smallSpec)).toBe(true);
    expect(isFirstLapEligible(greatSpec)).toBe(false);
    expect(isFirstLapEligible(undefined)).toBe(false);
    expect(isFirstLapEligible({ circumferenceM: 0, spinMps: 0 })).toBe(false);

    // Great world retains Vista Hunt without offering unstartable First Lap.
    expect(
      resolveNextDiscoveryGoals({
        spec: greatSpec,
        hasActiveFlag: (f) => f === 'vista-hunts' || f === 'first-lap',
        canLaunchWaypoints: true,
      }),
    ).toEqual(['Vista Hunt']);

    // Small world retains both Vista Hunt & First Lap.
    expect(
      resolveNextDiscoveryGoals({
        spec: smallSpec,
        hasActiveFlag: (f) => f === 'vista-hunts' || f === 'first-lap',
        canLaunchWaypoints: true,
      }),
    ).toEqual(['Vista Hunt', 'First Lap']);

    // Great world with Vista Hunt disabled falls back to an achievable active or lazy goal.
    expect(
      resolveNextDiscoveryGoals({
        spec: greatSpec,
        hasActiveFlag: (f) => f === 'first-lap' || f === 'lore-decoder',
        canLaunchWaypoints: true,
      }),
    ).toEqual(['Lore Decoder']);
    expect(
      resolveNextDiscoveryGoals({
        spec: greatSpec,
        hasActiveFlag: (f) => f === 'first-lap',
        canLaunchWaypoints: true,
      }),
    ).toEqual(['Waypoints']);

    // No ring and no active flags yields empty list.
    expect(
      resolveNextDiscoveryGoals({
        spec: undefined,
        hasActiveFlag: () => false,
        canLaunchWaypoints: false,
      }),
    ).toEqual([]);
  });

  it('updates prompt eligibility across ring switches and clears stale prompts (#5977)', () => {
    const docTarget = new EventTarget();
    const winTarget = new EventTarget();
    const head = new FakeElement('head');
    const body = new FakeElement('body');
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const fakeDoc = Object.assign(docTarget, {
      head,
      body,
      documentElement: new FakeElement('html'),
      createElement: (tag: string) => new FakeElement(tag),
      getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
      querySelector: () => null,
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = winTarget as unknown as Window & typeof globalThis;

    const app: {
      spec: RingSpec | undefined;
      address?: { flags?: string[] };
      onRingChange: (fn: (next: AppRingUpdate) => void) => () => void;
    } = {
      spec: greatSpec,
      onRingChange(fn) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    };
    const emitRingChange = (nextSpec: RingSpec) => {
      app.spec = nextSpec;
      for (const fn of ringListeners) {
        fn({ spec: nextSpec } as AppRingUpdate);
      }
    };

    const handle = attachDiscoveryGoals({
      app: app as unknown as App,
      hasActiveFlag: (f) => f === 'vista-hunts' || f === 'first-lap',
    });

    // 1. Great ring omits First Lap while keeping Vista Hunt.
    winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: {} }));
    expect(body.children).toHaveLength(1);
    expect(body.children[0]?.children[0]?.textContent).toBe('What’s next? Vista Hunt in Tools (/)');

    // 2. Switching great -> small clears previous prompt and re-enables First Lap on next prompt.
    emitRingChange(smallSpec);
    expect(body.children).toHaveLength(0);
    winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: {} }));
    expect(body.children[0]?.children[0]?.textContent).toBe(
      'What’s next? Vista Hunt · First Lap in Tools (/)',
    );

    // 3. Switching small -> great while prompt is visible removes stale First Lap offer immediately.
    emitRingChange(greatSpec);
    expect(body.children).toHaveLength(0);
    winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: {} }));
    expect(body.children[0]?.children[0]?.textContent).toBe('What’s next? Vista Hunt in Tools (/)');

    handle.stop();
    expect(ringListeners.size).toBe(0);

    // 4. Great ring without vista-hunts offers Waypoints instead of an unstartable First Lap.
    const noVistaHandle = attachDiscoveryGoals({
      app: { spec: greatSpec } as unknown as App,
      hasActiveFlag: (f) => f === 'first-lap',
    });
    winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: {} }));
    expect(body.children[0]?.children[0]?.textContent).toBe('What’s next? Waypoints in Tools (/)');
    noVistaHandle.stop();

    // 5. Explicit waypoints opt-out (`no-waypoints` / `-waypoints`) prevents Waypoints fallback.
    for (const optOut of ['no-waypoints', '-waypoints']) {
      const optedOutHandle = attachDiscoveryGoals({
        app: { spec: greatSpec, address: { flags: [optOut] } } as unknown as App,
        hasActiveFlag: (f) => f === 'first-lap',
      });
      winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: {} }));
      expect(body.children).toHaveLength(0);
      optedOutHandle.stop();
    }
  });
});
