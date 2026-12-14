// Unit tests for Discovery & Goals (`tool-dock/discovery-goals.ts`, #5375, #5977):
// - Pure `buildFlagEnableUrl`, `isFirstLapEligible`, & `resolveNextDiscoveryGoals` guardrails
// - Quiet 1-line `first-light:next` continuation prompt across small & great rings + ring switches
// - Built-in lazy in-page `waypoints` launch routing without full page reload
import type { RingSpec } from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import type { LoreJourneyClueEventDetail, LoreJourneyClueSummary } from '../lore-decoder/types.ts';
import { LORE_JOURNEY_CLUE_EVENT, LORE_OPEN_CLUE_EVENT } from './discovery-css.ts';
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

  it('connects active Builder journey clues into Tools Discovery & Goals, first-light:next, Waypoint gating, and Clean/ring resets (#5979)', () => {
    class ClueFakeElement extends FakeElement {
      href = '';
      dataset: Record<string, string> = {};
      firstElementChild: ClueFakeElement | null = null;
      get firstChild(): ClueFakeElement | null {
        return (this.children[0] as ClueFakeElement | undefined) ?? null;
      }
      insertBefore(node: ClueFakeElement, ref: ClueFakeElement | null): ClueFakeElement {
        node.parentNode = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, node);
        else this.children.push(node);
        return node;
      }
      replaceChildren(...nodes: ClueFakeElement[]): void {
        this.children.length = 0;
        this.append(...nodes);
      }
      contains(node: ClueFakeElement): boolean {
        if (node === this) return true;
        return this.children.some((c) => (c as ClueFakeElement).contains?.(node) ?? c === node);
      }
      override querySelector(sel: string): ClueFakeElement | null {
        const walk = (root: ClueFakeElement): ClueFakeElement | null => {
          for (const rawCh of root.children) {
            const ch = rawCh as ClueFakeElement;
            if (
              sel === 'details.aw-tooldock-discovery' &&
              ch.className.includes('aw-tooldock-discovery')
            ) {
              return ch;
            }
            if (
              sel === '.aw-tooldock-group[aria-label="Explore"]' &&
              ch.className.includes('aw-tooldock-group') &&
              ch.getAttribute('aria-label') === 'Explore'
            ) {
              return ch;
            }
            const toolMatch = /^button\[data-tool-id="([^"]+)"\]$/.exec(sel);
            if (
              toolMatch &&
              ch.tagName === 'button' &&
              ch.getAttribute('data-tool-id') === toolMatch[1]
            ) {
              return ch;
            }
            const clueActMatch = /\[data-clue-action="([^"]+)"\]/.exec(sel);
            if (clueActMatch && ch.getAttribute('data-clue-action') === clueActMatch[1]) {
              return ch;
            }
            const cls = sel.startsWith('.') ? sel.slice(1).split('[')[0] : null;
            if (cls && ch.className.split(/\s+/).includes(cls)) return ch;
            const nested = walk(ch);
            if (nested) return nested;
          }
          return null;
        };
        return walk(this);
      }
    }

    const docTarget = new EventTarget();
    const winTarget = new EventTarget();
    const head = new ClueFakeElement('head');
    const body = new ClueFakeElement('body');
    const html = new ClueFakeElement('html');

    const dialog = new ClueFakeElement('dialog');
    dialog.className = 'aw-tooldock-dialog';
    dialog.open = true;
    const list = new ClueFakeElement('div');
    list.className = 'aw-tooldock-list';
    const exploreGroup = new ClueFakeElement('section');
    exploreGroup.className = 'aw-tooldock-group';
    exploreGroup.setAttribute('aria-label', 'Explore');
    const title = new ClueFakeElement('div');
    title.className = 'aw-tooldock-group-title';
    title.textContent = 'Explore';
    const vistaBtn = new ClueFakeElement('button');
    vistaBtn.setAttribute('data-tool-id', 'vista-hunts');
    exploreGroup.append(title, vistaBtn);
    list.append(exploreGroup);
    dialog.append(list);
    body.append(dialog);

    const openClueEvents: unknown[] = [];
    winTarget.addEventListener(LORE_OPEN_CLUE_EVENT, (ev) => {
      openClueEvents.push((ev as CustomEvent).detail);
    });

    const fakeDoc = Object.assign(docTarget, {
      head,
      body,
      documentElement: html,
      createElement: (tag: string) => new ClueFakeElement(tag),
      getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
      querySelector: (sel: string): ClueFakeElement | null => {
        if (sel === 'dialog.aw-tooldock-dialog') return dialog;
        if (sel.includes('aw-tooldock-discovery'))
          return dialog.querySelector('details.aw-tooldock-discovery');
        return body.querySelector(sel);
      },
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = winTarget as unknown as Window & typeof globalThis;

    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const smallKey = ringKey(smallSpec);
    const greatKey = ringKey(greatSpec);
    const app: {
      spec: RingSpec;
      address: { flags: string[] };
      flags: string[];
      onRingChange: (fn: (next: AppRingUpdate) => void) => () => void;
    } = {
      spec: smallSpec,
      address: { flags: ['lore-decoder', 'vista-hunts'] },
      flags: ['lore-decoder', 'vista-hunts'],
      onRingChange(fn) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    };

    let loreEnabled = true;
    const handle = attachDiscoveryGoals({
      app: app as unknown as App,
      hasActiveFlag: (f) => (f === 'lore-decoder' ? loreEnabled : f === 'vista-hunts'),
    });

    const sampleClue: LoreJourneyClueSummary = {
      clueId: 'clue:1',
      ringKey: smallKey,
      anchorSiteId: 'anchor:0',
      targetSiteId: 'site:2',
      targetKind: 'vault',
      targetLabel: 'Builder vault',
      targetPos: { ts0: 0, s: 650, u: 12, h: 15 },
      anchorPos: { ts0: 0, s: 120, u: 0, h: 10 },
      bearing: 'spinward',
      distanceM: 530,
      clueText: 'Inscription points to a Builder vault ~540 m spinward.',
      historyFact: 'Sealed early.',
      returnHref: '/r/small-discovery-test',
      status: 'active',
      journalRecorded: false,
    };

    // Wrong ringKey clue is ignored cleanly.
    winTarget.dispatchEvent(
      new CustomEvent<LoreJourneyClueEventDetail>(LORE_JOURNEY_CLUE_EVENT, {
        detail: {
          active: true,
          phase: 'offered',
          ringKey: greatKey,
          clue: { ...sampleClue, ringKey: greatKey },
        },
      }),
    );
    expect(dialog.querySelector('.aw-tooldock-clue-row')).toBeNull();

    // Matching clue populates Discovery & Goals row + Reopen clue action.
    winTarget.dispatchEvent(
      new CustomEvent<LoreJourneyClueEventDetail>(LORE_JOURNEY_CLUE_EVENT, {
        detail: { active: true, phase: 'offered', ringKey: smallKey, clue: sampleClue },
      }),
    );
    const clueRow = dialog.querySelector('.aw-tooldock-clue-row');
    expect(clueRow).not.toBeNull();
    expect(clueRow?.children[0]?.textContent).toBe('Clue: Builder vault · ~530 m spinward');
    expect(clueRow?.querySelector('[data-clue-action="waypoint"]')).not.toBeNull();

    clueRow?.querySelector('[data-clue-action="reopen"]')?.click();
    expect(openClueEvents).toHaveLength(1);
    expect(dialog.open).toBe(false);

    // first-light:next shows calm clue continuation prompt with Open clue + Set waypoint.
    winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: { ringKey: smallKey } }));
    const nextPill = body.children.find((c) => c.className === 'aw-fl-next');
    expect(nextPill).toBeDefined();
    expect(nextPill?.children[0]?.textContent).toBe(
      'Clue in mind: Builder vault (~530 m spinward)',
    );
    nextPill?.children[1]?.click();
    expect(openClueEvents).toHaveLength(2);
    expect(body.children.some((c) => c.className === 'aw-fl-next')).toBe(false);

    // When clue completes ('discovered'), row clears and first-light:next reverts to #5977 goals.
    winTarget.dispatchEvent(
      new CustomEvent<LoreJourneyClueEventDetail>(LORE_JOURNEY_CLUE_EVENT, {
        detail: {
          active: true,
          phase: 'discovered',
          ringKey: smallKey,
          clue: { ...sampleClue, status: 'discovered', journalRecorded: true },
        },
      }),
    );
    expect(dialog.querySelector('.aw-tooldock-clue-row')).toBeNull();
    winTarget.dispatchEvent(new CustomEvent('first-light:next', { detail: { ringKey: smallKey } }));
    const fallbackPill = body.children.find((c) => c.className === 'aw-fl-next');
    expect(fallbackPill?.children[0]?.textContent).toBe('What’s next? Vista Hunt in Tools (/)');

    // Ring switch resets clue & next prompt immediately; disabling lore-decoder hides clue row.
    loreEnabled = false;
    winTarget.dispatchEvent(
      new CustomEvent<LoreJourneyClueEventDetail>(LORE_JOURNEY_CLUE_EVENT, {
        detail: { active: true, phase: 'active', ringKey: smallKey, clue: sampleClue },
      }),
    );
    expect(dialog.querySelector('.aw-tooldock-clue-row')).toBeNull();

    for (const fn of ringListeners) fn({ spec: greatSpec } as AppRingUpdate);
    expect(body.children.some((c) => c.className === 'aw-fl-next')).toBe(false);
    handle.stop();
  });

  it('ignores unrelated body mutations, drains takeRecords on self-sync, and exposes popover/44px CSS (#6082)', () => {
    class ObserverFakeEl extends FakeElement {
      matches(sel: string): boolean {
        return sel
          .split(',')
          .map((s) => s.trim())
          .some((part) => {
            if (part === 'dialog.aw-tooldock-dialog') {
              return this.tagName === 'dialog' && this.classList.contains('aw-tooldock-dialog');
            }
            if (part === 'details.aw-tooldock-discovery') {
              return this.tagName === 'details' && this.classList.contains('aw-tooldock-discovery');
            }
            if (part === '.aw-tooldock-group[aria-label="Explore"]') {
              return (
                this.classList.contains('aw-tooldock-group') &&
                this.getAttribute('aria-label') === 'Explore'
              );
            }
            const toolMatch = /^button\[data-tool-id="([^"]+)"\]$/.exec(part);
            if (toolMatch) {
              return (
                this.tagName === 'button' && this.getAttribute('data-tool-id') === toolMatch[1]
              );
            }
            if (part.startsWith('.'))
              return this.classList.contains(part.slice(1).split('[')[0] ?? '');
            return false;
          });
      }
      closest(sel: string): ObserverFakeEl | null {
        let cur: ObserverFakeEl | null = this;
        while (cur) {
          if (cur.matches(sel)) return cur;
          cur = cur.parentNode as ObserverFakeEl | null;
        }
        return null;
      }
      override querySelector(sel: string): ObserverFakeEl | null {
        for (const ch of this.children) {
          const el = ch as ObserverFakeEl;
          if (el.matches(sel)) return el;
          const deep = el.querySelector(sel);
          if (deep) return deep;
        }
        return null;
      }
    }

    const head = new ObserverFakeEl('head');
    const body = new ObserverFakeEl('body');
    const html = new ObserverFakeEl('html');
    const dialog = new ObserverFakeEl('dialog');
    dialog.className = 'aw-tooldock-dialog';
    dialog.open = true;
    const list = new ObserverFakeEl('div');
    list.className = 'aw-tooldock-list';
    const explore = new ObserverFakeEl('section');
    explore.className = 'aw-tooldock-group';
    explore.setAttribute('aria-label', 'Explore');
    const title = new ObserverFakeEl('div');
    title.className = 'aw-tooldock-group-title';
    title.textContent = 'Explore';
    const vistaBtn = new ObserverFakeEl('button');
    vistaBtn.setAttribute('data-tool-id', 'vista-hunts');
    explore.append(title, vistaBtn);
    list.append(explore);
    dialog.append(list);
    body.append(dialog);

    let dialogQueryCount = 0;
    const docTarget = new EventTarget();
    const winTarget = new EventTarget();
    const fakeDoc = Object.assign(docTarget, {
      head,
      body,
      documentElement: html,
      createElement: (tag: string) => new ObserverFakeEl(tag),
      getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
      querySelector: (sel: string): ObserverFakeEl | null => {
        if (sel === 'dialog.aw-tooldock-dialog') {
          dialogQueryCount += 1;
          return dialog;
        }
        if (sel.includes('aw-tooldock-discovery')) {
          return dialog.querySelector('.aw-tooldock-discovery');
        }
        return body.querySelector(sel);
      },
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = winTarget as unknown as Window & typeof globalThis;

    const origObserver = (globalThis as { MutationObserver?: unknown }).MutationObserver;
    let capturedCallback: ((records: MutationRecord[]) => void) | null = null;
    let takeRecordsCalls = 0;
    class StubMutationObserver {
      constructor(cb: (records: MutationRecord[]) => void) {
        capturedCallback = cb;
      }
      observe(): void {}
      disconnect(): void {}
      takeRecords(): MutationRecord[] {
        takeRecordsCalls += 1;
        return [];
      }
    }
    (globalThis as { MutationObserver?: unknown }).MutationObserver = StubMutationObserver;

    const app = {
      spec: smallSpec,
      address: { flags: ['lore-decoder', 'vista-hunts'] },
      flags: ['lore-decoder', 'vista-hunts'],
      onRingChange: () => () => {},
    } as unknown as App;

    try {
      const handle = attachDiscoveryGoals({
        app,
        hasActiveFlag: () => true,
      });

      const styleText =
        head.children.find((c) => c.id === 'aw-tool-dock-discovery-style')?.textContent ?? '';
      expect(styleText).toContain('z-index: var(--aw-z-hud-popover, 50);');
      expect(styleText).toContain('@media (max-width: 640px), (pointer: coarse)');
      expect(styleText).toContain(
        '.aw-fl-next-btn, .aw-fl-next-close { min-height: 44px; min-width: 44px; }',
      );

      const observerCb = capturedCallback as ((records: MutationRecord[]) => void) | null;
      expect(observerCb).not.toBeNull();
      dialogQueryCount = 0;
      takeRecordsCalls = 0;

      // 1. Unrelated body childList & non-tooldock attribute mutations must not query or sync.
      const unrelatedToast = new ObserverFakeEl('div');
      unrelatedToast.className = 'aw-toast';
      const unrelatedPump = new ObserverFakeEl('details');
      unrelatedPump.className = 'aw-pump-basin';
      observerCb?.([
        {
          type: 'childList',
          target: body as unknown as Node,
          addedNodes: [unrelatedToast] as unknown as NodeList,
          removedNodes: [] as unknown as NodeList,
        } as MutationRecord,
        {
          type: 'attributes',
          target: unrelatedPump as unknown as Node,
          attributeName: 'open',
        } as MutationRecord,
      ]);
      expect(dialogQueryCount).toBe(0);
      expect(takeRecordsCalls).toBe(0);

      // 2. Relevant attribute mutation on dialog.aw-tooldock-dialog triggers sync + takeRecords() drain.
      observerCb?.([
        {
          type: 'attributes',
          target: dialog as unknown as Node,
          attributeName: 'open',
        } as MutationRecord,
      ]);
      expect(dialogQueryCount).toBeGreaterThanOrEqual(1);
      expect(takeRecordsCalls).toBeGreaterThanOrEqual(1);

      // 3. Nested toggle inside details.aw-tooldock-discovery is ignored cleanly.
      const ownedDetails = dialog.querySelector('.aw-tooldock-discovery');
      expect(ownedDetails).not.toBeNull();
      dialogQueryCount = 0;
      observerCb?.([
        {
          type: 'attributes',
          target: ownedDetails as unknown as Node,
          attributeName: 'open',
        } as MutationRecord,
      ]);
      expect(dialogQueryCount).toBe(0);

      handle.stop();
    } finally {
      if (origObserver === undefined) {
        delete (globalThis as { MutationObserver?: unknown }).MutationObserver;
      } else {
        (globalThis as { MutationObserver?: unknown }).MutationObserver = origObserver;
      }
    }
  });
});
