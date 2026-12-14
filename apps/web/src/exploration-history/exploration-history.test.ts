// Comprehensive Node tests & vertical-slice DOM tests for Exploration History (#5983).
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { ringSpecFromName } from '../world.ts';
import {
  aggregateExplorationHistory,
  attachExplorationHistory,
  attachExplorationHistoryShell,
  EXPLORATION_HISTORY_CSS,
  EXPLORATION_HISTORY_OPEN_EVENT,
  EXPLORATION_HISTORY_REFRESH_EVENT,
  EXPLORATION_SOURCE_OWNERSHIP,
  formatHistoryTimestamp,
  loadDayPostcardObjectUrl,
  readExplorationSnapshotFromBrowser,
  type StorageLikeReader,
} from './public.ts';

class FakeElement {
  tagName: string;
  className = '';
  textContent = '';
  hidden = false;
  type = '';
  value = '';
  placeholder = '';
  src = '';
  alt = '';
  open = false;
  scrollTop = 0;
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  attributes = new Map<string, string>();
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  focused = false;
  readonly doc: FakeDocument;

  constructor(doc: FakeDocument, tagName: string) {
    this.doc = doc;
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
    if (k === 'open') this.open = false;
  }
  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((x) => x !== fn),
    );
  }
  dispatchEvent(ev: { type: string; key?: string; preventDefault?: () => void }): boolean {
    for (const fn of this.listeners.get(ev.type) ?? []) {
      fn(ev);
    }
    return true;
  }
  click(): void {
    this.dispatchEvent({ type: 'click', preventDefault: () => {} });
  }
  focus(): void {
    this.focused = true;
    this.doc.activeElement = this;
  }
  showModal(): void {
    this.open = true;
  }
  close(): void {
    this.open = false;
    this.dispatchEvent({ type: 'close' });
  }
}

class FakeDocument {
  body: FakeElement;
  activeElement: FakeElement | null = null;
  listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor() {
    this.body = new FakeElement(this, 'body');
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((x) => x !== fn),
    );
  }
  dispatchEvent(ev: { type: string }): boolean {
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
    return true;
  }
}

function collectText(el: FakeElement): string {
  return [el.textContent, ...el.children.map(collectText)].filter(Boolean).join('\n');
}

function findButtons(root: FakeElement): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (el: FakeElement) => {
    if (el.tagName === 'BUTTON') out.push(el);
    for (const c of el.children) walk(c);
  };
  walk(root);
  return out;
}

describe('exploration-history (#5983)', () => {
  it('documents authoritative store ownership and formats unknown vs valid timestamps accurately', () => {
    expect(EXPLORATION_SOURCE_OWNERSHIP.length).toBeGreaterThanOrEqual(12);
    expect(formatHistoryTimestamp(null)).toBe('Unknown time');
    expect(formatHistoryTimestamp(0)).toBe('Unknown time');
    expect(formatHistoryTimestamp(Number.NaN)).toBe('Unknown time');
    expect(formatHistoryTimestamp(1_765_500_000_000)).toContain('UTC');
  });

  it('keeps same-named rings & private/shared contexts separate, deduplicates discoveries, preserves authorship, and handles unavailable generators & missing images', () => {
    const index = aggregateExplorationHistory(
      {
        currentSession: {
          ringKey: 'canyon-rift-v1:000000000000000a:h1',
          ringSlug: 'amber-hollow',
          ringName: 'Amber Hollow',
          context: 'private',
          generatorId: 'canyon-rift-v1',
          vehicle: {
            kind: 'ship',
            pos: { ts0: 0, s: 120, u: 10, h: 45 },
            sectorCode: 'kora-veli',
          },
        },
        fieldJournals: [
          {
            ringKey: 'canyon-rift-v1:000000000000000a:h1',
            ringName: 'Amber Hollow',
            generatorId: 'canyon-rift-v1',
            context: 'private',
            visitedProvinces: [2],
            entries: [
              {
                id: 'fj-1',
                seq: 1,
                kind: 'survey',
                pos: { ts0: 0, s: 500, u: -40, h: 2 },
                sectorCode: 'tavu-mirel',
                elevationM: 2,
                tags: ['builder-ruin', 'glyph-sighting'],
                glyph: 'water',
                simTimeS: 42,
                recordedAtMs: 1_765_400_000_000,
                pinned: true,
                author: 'mara-voss',
                note: 'Submerged ruin inscription',
              },
              // Repeated sighting of same glyph + sector should deduplicate cleanly
              {
                id: 'fj-1-dup',
                seq: 2,
                kind: 'survey',
                pos: { ts0: 0, s: 502, u: -41, h: 2 },
                sectorCode: 'tavu-mirel',
                elevationM: 2,
                tags: ['glyph-sighting'],
                glyph: 'water',
                simTimeS: 45,
                recordedAtMs: null,
                pinned: false,
                author: 'local',
              },
            ],
          },
          {
            // Second ring with IDENTICAL display name "Amber Hollow" + different seed & unavailable generator
            ringKey: 'legacy-vault-v0:0000000000000099:h9',
            ringName: 'Amber Hollow',
            generatorId: 'legacy-vault-v0',
            context: 'shared',
            visitedProvinces: [1],
            entries: [
              {
                id: 'fj-old-1',
                seq: 1,
                kind: 'landmark',
                pos: { ts0: 0, s: 900, u: 12, h: 15 },
                sectorCode: 'nilo-pesa',
                elevationM: 15,
                tags: ['vista'],
                glyph: null,
                simTimeS: 10,
                recordedAtMs: null,
                pinned: false,
                author: 'imported-traveler',
                note: 'Legacy arch without timestamp',
              },
            ],
          },
        ],
        gearRecords: [
          {
            ringKey: 'legacy-vault-v0:0000000000000099:h9',
            ringName: 'Amber Hollow',
            generatorId: 'legacy-vault-v0',
            context: 'shared',
            equippedSuit: 'survey',
            beacons: [],
            parkedVehicle: {
              kind: 'flycycle',
              pos: { ts0: 0, s: 880, u: 10, h: 12 },
              sectorCode: 'nilo-pesa',
              observedAtMs: 1_765_100_000_000,
            },
          },
        ],
        dayPostcards: [
          {
            key: 'dp-missing',
            date: '2026-12-10',
            index: 0,
            url: '/r/amber-hollow',
            mime: 'image/png',
            width: 240,
            height: 150,
            savedAtMs: 1_765_410_000_000,
            imageAvailable: false,
            ringKey: 'canyon-rift-v1:000000000000000a:h1',
            ringName: 'Amber Hollow',
            generatorId: 'canyon-rift-v1',
          },
        ],
        loreDecoder: [
          {
            ringKey: 'legacy-vault-v0:0000000000000099:h9',
            ringName: 'Amber Hollow',
            generatorId: 'legacy-vault-v0',
            context: 'shared',
            sightings: { passage: 1, star: 3 },
            decoded: ['star'],
            studiedSites: ['nilo-pesa'],
          },
        ],
      },
      { builtAtMs: 1_765_500_000_000 },
    );

    expect(index.rings).toHaveLength(2);
    const privateRing = index.rings[0];
    const sharedRing = index.rings[1];
    if (!privateRing || !sharedRing) throw new Error('expected 2 ring records');

    expect(privateRing.displayName).toBe('Amber Hollow');
    expect(sharedRing.displayName).toBe('Amber Hollow');
    expect(privateRing.ringIdentityId).not.toBe(sharedRing.ringIdentityId);
    expect(privateRing.disambiguator).toContain('Private (/r/)');
    expect(sharedRing.disambiguator).toContain('Shared (/w/)');
    expect(sharedRing.disambiguator).toContain('seed 00000000');

    // Vehicle status strictly distinguishes active current vs historical last-seen
    expect(privateRing.vehicle?.status).toBe('current');
    expect(privateRing.vehicle?.kind).toBe('ship');
    expect(sharedRing.vehicle?.status).toBe('last-seen');
    expect(sharedRing.vehicle?.kind).toBe('flycycle');

    // Repeated discovery collapsed & author preserved
    const ruinItem = privateRing.items.find((i) => i.title === 'Submerged ruin inscription');
    expect(ruinItem?.author).toBe('mara-voss');
    expect(
      privateRing.items.filter((i) => i.dedupKey === 'fj:survey:water:tavu-mirel'),
    ).toHaveLength(1);

    // Missing image preserved safely
    const photoItem = privateRing.items.find((i) => i.category === 'photos');
    expect(photoItem?.photo?.imageStatus).toBe('missing');

    // Unavailable generator fallback + unknown timestamp + open lead filtering
    expect(sharedRing.generatorAvailable).toBe(false);
    expect(sharedRing.generatorFallbackNote).toContain('legacy-vault-v0');
    const legacyNote = sharedRing.items.find((i) => i.title === 'Legacy arch without timestamp');
    expect(legacyNote?.recordedAtMs).toBeNull();
    expect(legacyNote?.author).toBe('imported-traveler');
    expect(sharedRing.counts.openLeads).toBe(1);
    expect(
      sharedRing.items.some((i) => i.category === 'open-leads' && i.title.includes('passage')),
    ).toBe(true);
  });

  it('degrades gracefully when IndexedDB is blocked and never mutates source storage', async () => {
    const writes: string[] = [];
    const data = new Map<string, string>([
      [
        'arcward.journal.v1',
        JSON.stringify({
          v: 1,
          rings: {
            'ring-a': {
              worldName: 'Salt Reef',
              generator: 'archipelago-v1',
              habitatClass: 'Open Ring',
              walkDistanceM: 1200,
              flightDistanceM: 300,
              timeExploringS: 90,
              milestones: { 'first-steps': 1_765_200_000_000 },
            },
          },
          entries: [],
        }),
      ],
      ['arcward.fauna.sightings.v1', '{corrupt-json'],
    ]);
    const storage: StorageLikeReader = {
      get length() {
        return data.size;
      },
      key(i) {
        return [...data.keys()][i] ?? null;
      },
      getItem(k) {
        return data.get(k) ?? null;
      },
    };
    const throwingIdb = {
      open() {
        writes.push('attempted-open');
        throw new Error('SecurityError');
      },
    } as unknown as IDBFactory;

    const raw = await readExplorationSnapshotFromBrowser({ storage, indexedDB: throwingIdb });
    const index = aggregateExplorationHistory(raw);
    expect(index.rings).toHaveLength(1);
    expect(index.rings[0]?.displayName).toBe('Salt Reef');
    expect(index.sectionErrors.some((e) => e.source === 'atlas-store')).toBe(true);
    expect(index.rings[0]?.vehicle).toBeNull();
  });

  it('aborts onupgradeneeded cleanly in openIdbReadonly without errors when databases do not exist (#6161)', async () => {
    const events: string[] = [];
    const preventDefaults: number[] = [];
    const missingIdb = {
      open(name: string) {
        const req: {
          onupgradeneeded?: () => void;
          onsuccess?: () => void;
          onerror?: (ev: { preventDefault: () => void }) => void;
          onblocked?: () => void;
          transaction?: { abort: () => void };
        } = {
          transaction: {
            abort() {
              events.push(`abort:${name}`);
              queueMicrotask(() => {
                req.onerror?.({
                  preventDefault() {
                    preventDefaults.push(1);
                    events.push(`preventDefault:${name}`);
                  },
                });
              });
            },
          },
        };
        queueMicrotask(() => req.onupgradeneeded?.());
        return req;
      },
    } as unknown as IDBFactory;

    const storage: StorageLikeReader = {
      length: 0,
      key: () => null,
      getItem: () => null,
    };

    const raw = await readExplorationSnapshotFromBrowser({ storage, indexedDB: missingIdb });
    const index = aggregateExplorationHistory(raw);
    expect(index.sectionErrors).toEqual([]);
    expect(events).toEqual([
      'abort:arcward-atlas',
      'preventDefault:arcward-atlas',
      'abort:arcward-field-journal-v1',
      'preventDefault:arcward-field-journal-v1',
      'abort:arcward-day-postcards',
      'preventDefault:arcward-day-postcards',
    ]);
    expect(await loadDayPostcardObjectUrl('day-postcard:2026-12-14:0', missingIdb)).toEqual({
      available: false,
    });
    expect(preventDefaults).toHaveLength(4);

    // Non-upgrade errors (e.g. storage unavailable) still report sectionErrors cleanly.
    const failingIdb = {
      open() {
        const req: { onerror?: (ev: { preventDefault: () => void }) => void } = {};
        queueMicrotask(() => req.onerror?.({ preventDefault() {} }));
        return req;
      },
    } as unknown as IDBFactory;
    const failed = aggregateExplorationHistory(
      await readExplorationSnapshotFromBrowser({ storage, indexedDB: failingIdb }),
    );
    expect(failed.sectionErrors.some((e) => e.source === 'atlas-store')).toBe(true);
    expect(failed.sectionErrors.some((e) => e.source === 'field-journal')).toBe(true);
  });

  it('runs the vertical slice UI: lazy open, empty first-time guide, zero teleport on selection, confirm-to-travel, back focus/scroll, live refresh, and large-history speed', async () => {
    const doc = new FakeDocument();
    const travelCalls: string[] = [];
    const photoCalls: string[] = [];
    let scanCount = 0;

    let dynamicLeadInserted = false;
    const ctrl = attachExplorationHistory({
      doc: doc as unknown as Document,
      showTrigger: true,
      onConfirmTravel: (target) => {
        travelCalls.push(target.canonicalUrl);
      },
      photoLoader: async (p) => {
        photoCalls.push(p.key);
        return { available: false, reason: 'removed' };
      },
      snapshotReader: async () => {
        scanCount++;
        if (scanCount === 1) {
          // First-time player: zero visited rings
          return { atlasRings: [], fieldJournals: [] };
        }
        return {
          expeditionJournal: {
            rings: [
              {
                ringKey: 'canyon-rift-v1:1:1',
                worldName: 'Iron Veil',
                generatorId: 'canyon-rift-v1',
                habitatClass: 'Open Ring',
                walkDistanceM: 420,
                flightDistanceM: 0,
                timeExploringS: 45,
                milestones: { 'first-steps': 1_765_300_000_000 },
              },
            ],
            entries: [
              {
                id: 'submerged-glyph',
                ringKey: 'canyon-rift-v1:1:1',
                worldName: 'Iron Veil',
                createdAtMs: 1_765_300_000_000,
                note: 'Parked flycycle by submerged ruin',
                pinned: true,
                generator: 'canyon-rift-v1',
                habitatClass: 'Open Ring',
                stripLabel: null,
                posS: 400,
                posU: 20,
                altitudeM: 3,
                mode: 'walk',
                deepLinkUrl: '/r/iron-veil/tavu-mirel/0,0',
                author: 'local',
              },
            ],
          },
          loreDecoder: dynamicLeadInserted
            ? [
                {
                  ringKey: 'canyon-rift-v1:1:1',
                  ringName: 'Iron Veil',
                  generatorId: 'canyon-rift-v1',
                  sightings: { water: 2 },
                  decoded: [],
                  studiedSites: ['tavu-mirel'],
                },
              ]
            : [],
          vistaBookmarks: [
            {
              id: 'vista-1',
              label: 'Arch Horizon',
              path: '/r/iron-veil/tavu-mirel/0,0',
              ring: 'iron-veil',
              ringClass: 'great',
              savedAt: 1_765_301_000_000,
              ringKey: 'canyon-rift-v1:1:1',
            },
          ],
        };
      },
    });

    // Zero scans before open!
    expect(scanCount).toBe(0);
    expect(photoCalls).toHaveLength(0);

    // First open -> helpful first-step onboarding banner (not blank tabs)
    await ctrl.open();
    expect(scanCount).toBe(1);
    expect(collectText(ctrl.panel.dialog as unknown as FakeElement)).toContain(
      'Start your personal exploration record',
    );

    // Refresh with visited data -> select ring -> zero automatic teleport
    await ctrl.refresh();
    const ringBtn = findButtons(ctrl.panel.dialog as unknown as FakeElement).find((b) =>
      collectText(b).includes('Iron Veil'),
    );
    expect(ringBtn).toBeDefined();
    const listBox = (ctrl.panel.dialog as unknown as FakeElement).children.find((c) =>
      c.children.some((g) => g.className === 'aw-eh-list'),
    )?.children[0];
    if (listBox) listBox.scrollTop = 140;

    ringBtn?.click();
    expect(travelCalls).toHaveLength(0);
    // Lazy photoLoader called only after opening a ring with a photo
    expect(photoCalls).toEqual(['vista:vista-1']);

    // Live save update while open picks up new clue without closing or breaking state
    dynamicLeadInserted = true;
    doc.dispatchEvent({ type: EXPLORATION_HISTORY_REFRESH_EVENT });
    await Promise.resolve();
    await Promise.resolve();
    expect(collectText(ctrl.panel.dialog as unknown as FakeElement)).toContain('Open lead');

    // Click "Preview return" -> still zero travel until explicit confirm!
    const previewBtn = findButtons(ctrl.panel.dialog as unknown as FakeElement).find(
      (b) => b.textContent === 'Preview return',
    );
    expect(previewBtn).toBeDefined();
    previewBtn?.click();
    expect(travelCalls).toHaveLength(0);
    expect(collectText(ctrl.panel.dialog as unknown as FakeElement)).toContain(
      'Confirm return destination',
    );

    const confirmTravelBtn = findButtons(ctrl.panel.dialog as unknown as FakeElement).find((b) =>
      b.textContent.startsWith('Travel to '),
    );
    confirmTravelBtn?.click();
    expect(travelCalls).toEqual(['/r/iron-veil/tavu-mirel/0,0']);

    // Back restores scrollTop + focus onto originating ring card button
    const backBtn = findButtons(ctrl.panel.dialog as unknown as FakeElement).find(
      (b) => b.textContent === 'Back to rings',
    );
    backBtn?.click();
    const restoredListBox = (ctrl.panel.dialog as unknown as FakeElement).children.find((c) =>
      c.children.some((g) => g.className === 'aw-eh-list'),
    )?.children[0];
    expect(restoredListBox?.scrollTop).toBe(140);
    const restoredBtn = findButtons(ctrl.panel.dialog as unknown as FakeElement).find((b) =>
      collectText(b).includes('Iron Veil'),
    );
    expect(restoredBtn?.focused).toBe(true);

    // Large synthetic history performance benchmark (40 rings, 1,200 entries)
    const startMs = Date.now();
    const synthetic = aggregateExplorationHistory({
      fieldJournals: Array.from({ length: 40 }, (_, r) => ({
        ringKey: `canyon-rift-v1:${r}:abc${r}`,
        ringName: `Ring ${r}`,
        generatorId: 'canyon-rift-v1',
        visitedProvinces: [0],
        entries: Array.from({ length: 30 }, (__, e) => ({
          id: `e-${r}-${e}`,
          seq: e,
          kind: 'survey',
          pos: { ts0: 0, s: e * 10, u: 0, h: 1 },
          sectorCode: `sec-${e}`,
          elevationM: 5,
          tags: ['vista'],
          glyph: null,
          simTimeS: e,
          recordedAtMs: 1_765_000_000_000 + r * 1000 + e,
          pinned: e === 0,
          author: 'local',
          note: `Survey note ${e}`,
        })),
      })),
    });
    ctrl.panel.setIndex(synthetic);
    const elapsedMs = Date.now() - startMs;
    expect(synthetic.rings).toHaveLength(40);
    expect(elapsedMs).toBeLessThan(250);

    ctrl.dispose();
  });

  it('defers inner dialog DOM until open, loads snapshot on trigger click, refreshes on onRingChange while open with sequence guard, and leaks 0 ring listeners (#6111)', async () => {
    const doc = new FakeDocument();
    const ringListeners = new Set<() => void>();
    let currentRingName = 'Amber Hollow';
    let currentRingKey = 'ring-v1:1:a';
    let scans = 0;

    const ctrl = attachExplorationHistory({
      doc: doc as unknown as Document,
      onRingChange: (fn) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
      snapshotReader: async () => {
        scans += 1;
        return {
          currentSession: {
            ringKey: currentRingKey,
            ringSlug: currentRingName.toLowerCase().replace(/\s+/g, '-'),
            ringName: currentRingName,
            context: 'private',
            generatorId: 'ring-v1',
          },
        };
      },
      onConfirmTravel: () => {},
    });

    // Zero dialog child DOM and zero storage scans before first open.
    expect(scans).toBe(0);
    expect((ctrl.panel.dialog as unknown as FakeElement).children).toHaveLength(0);
    expect(ringListeners.size).toBe(1);

    // Closed ring switch does zero scans or DOM work.
    currentRingName = 'Silent Ridge';
    currentRingKey = 'ring-v1:2:b';
    for (const fn of ringListeners) fn();
    await Promise.resolve();
    expect(scans).toBe(0);
    expect((ctrl.panel.dialog as unknown as FakeElement).children).toHaveLength(0);

    // Clicking the resting launcher trigger builds the body and loads the latest ring immediately.
    const triggerBtn = (ctrl.panel.root as unknown as FakeElement).children.find(
      (c) => c.className === 'aw-eh-trigger',
    );
    expect(triggerBtn).toBeDefined();
    triggerBtn?.click();
    await vi.waitFor(() => {
      expect(scans).toBe(1);
      expect(collectText(ctrl.panel.dialog as unknown as FakeElement)).toContain('Silent Ridge');
    });

    // Live ring swap while drawer is open immediately refreshes rendered ring entries.
    currentRingName = 'Verdant Reach';
    currentRingKey = 'canyon-rift-v1:3:c';
    for (const fn of ringListeners) fn();
    await vi.waitFor(() => {
      expect(scans).toBe(2);
      expect(collectText(ctrl.panel.dialog as unknown as FakeElement)).toContain('Verdant Reach');
    });

    // Stale slower async scan never overwrites newer ring refresh (loadSeq guard).
    let resolveSlow!: (v: Awaited<ReturnType<typeof readExplorationSnapshotFromBrowser>>) => void;
    let callIdx = 0;
    const seqDoc = new FakeDocument();
    const seqCtrl = attachExplorationHistory({
      doc: seqDoc as unknown as Document,
      snapshotReader: () => {
        callIdx += 1;
        if (callIdx === 1) {
          return new Promise((r) => {
            resolveSlow = r;
          });
        }
        return Promise.resolve({
          currentSession: {
            ringKey: 'ring-v1:new:2',
            ringSlug: 'newer-ring',
            ringName: 'Newer Ring',
            context: 'private',
            generatorId: 'ring-v1',
          },
        });
      },
      onConfirmTravel: () => {},
    });
    const slowP = seqCtrl.open();
    await seqCtrl.refresh();
    expect(collectText(seqCtrl.panel.dialog as unknown as FakeElement)).toContain('Newer Ring');
    resolveSlow({
      currentSession: {
        ringKey: 'ring-v1:old:1',
        ringSlug: 'older-ring',
        ringName: 'Stale Older Ring',
        context: 'private',
        generatorId: 'ring-v1',
      },
    });
    await slowP;
    expect(collectText(seqCtrl.panel.dialog as unknown as FakeElement)).toContain('Newer Ring');
    expect(collectText(seqCtrl.panel.dialog as unknown as FakeElement)).not.toContain(
      'Stale Older Ring',
    );
    seqCtrl.dispose();

    ctrl.dispose();
    expect(ringListeners.size).toBe(0);
  });

  it('wires attachExplorationHistoryShell lazily, handles open events & travel validation, and keeps popover/44px/phone CSS guards (#6111)', async () => {
    expect(EXPLORATION_HISTORY_CSS).toContain('z-index: var(--aw-z-hud-pill, 15);');
    expect(EXPLORATION_HISTORY_CSS).toContain(
      '.aw-eh-host:has(dialog.aw-eh-dialog[open]) {\n  z-index: var(--aw-z-hud-popover, 50);',
    );
    expect(EXPLORATION_HISTORY_CSS).toContain('dialog.aw-eh-dialog {');
    expect(EXPLORATION_HISTORY_CSS).toContain('body:has(.aw-ui.aw-phone) .aw-eh-host');
    expect(EXPLORATION_HISTORY_CSS).toContain('@media (max-width: 640px), (pointer: coarse)');
    expect(EXPLORATION_HISTORY_CSS).toContain('min-height: 44px;');
    expect(await loadDayPostcardObjectUrl('not-a-postcard', null)).toEqual({ available: false });

    const doc = new FakeDocument();
    const specA = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    const specB = ringSpecFromName('velvet-ridge', { ringClass: 'small' }).spec;
    let activeSpec = specA;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const travels: string[] = [];

    const app = {
      get spec() {
        return activeSpec;
      },
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      flags: [],
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 25, u: 0, h: 4 }, look: [0, 0] as const }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const dispose = attachExplorationHistoryShell(app, {
      doc: doc as unknown as Document,
      onTravel: (path) => travels.push(path),
    });

    // Zero inner DOM nodes until opened via custom event or click.
    const hostEl = doc.body.children.find((c) => c.className === 'aw-eh-host');
    expect(hostEl).toBeDefined();
    const dialogEl = hostEl?.children.find((c) => c.tagName === 'DIALOG');
    expect(dialogEl?.children).toHaveLength(0);
    expect(ringListeners.size).toBe(1);

    // Open event hydrates current ring + lazy generators without page navigation.
    doc.dispatchEvent({ type: EXPLORATION_HISTORY_OPEN_EVENT });
    await vi.waitFor(
      () => {
        expect(dialogEl ? collectText(dialogEl) : '').toContain('Amber Hollow');
      },
      { interval: 10, timeout: 10_000 },
    );

    // Switching rings updates open drawer immediately.
    activeSpec = specB;
    for (const fn of ringListeners) fn({ spec: specB } as AppRingUpdate);
    await vi.waitFor(
      () => {
        expect(dialogEl ? collectText(dialogEl) : '').toContain('Velvet Ridge');
      },
      { interval: 10, timeout: 10_000 },
    );

    // Confirm travel uses canonical sanitized route.
    const ringCard = dialogEl
      ? findButtons(dialogEl).find((b) => collectText(b).includes('Velvet Ridge'))
      : undefined;
    ringCard?.click();
    const previewBtn = dialogEl
      ? findButtons(dialogEl).find((b) => b.textContent === 'Return to Velvet Ridge')
      : undefined;
    previewBtn?.click();
    const confirmBtn = dialogEl
      ? findButtons(dialogEl).find((b) => b.textContent.startsWith('Travel to '))
      : undefined;
    confirmBtn?.click();
    expect(travels).toHaveLength(1);
    expect(travels[0]?.startsWith('/r/velvet-ridge')).toBe(true);

    dispose();
    expect(ringListeners.size).toBe(0);
    expect(doc.body.children.some((c) => c.className === 'aw-eh-host')).toBe(false);
  }, 15_000);
});
