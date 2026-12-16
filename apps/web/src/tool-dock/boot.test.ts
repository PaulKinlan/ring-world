import {
  TOOL_DOCK_ACTION_EVENT,
  TOOL_DOCK_EVENT,
  TOOL_DOCK_READY_EVENT,
  type ToolDockDetail,
} from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  attachToolDock,
  buildFlagEnableUrl,
  buildToolDockItems,
  DEFAULT_TOOL_DOCK_CATALOG,
} from './boot.ts';

describe('tool-dock web bridge helpers', () => {
  it('exposes Autopilot, Craft, Dig, Draw Markings, and Build Shelter with actionable usage hints', () => {
    const byId = new Map(DEFAULT_TOOL_DOCK_CATALOG.map((e) => [e.id, e]));
    expect(byId.get('flight-autopilot')?.description).toMatch(/Cruise.*Tour.*Terrain-Follow/i);
    expect(byId.get('craft')?.description).toMatch(/Suit.*Flycycle.*Ship/i);
    expect(byId.get('digging')?.description).toMatch(/Q/i);
    expect(byId.get('world-markings')?.description).toMatch(/X/i);
    expect(byId.get('building')?.description).toMatch(/Shift\+B/i);

    const lazyIds = new Set(['digging', 'world-markings', 'building']);
    const loadedIds = new Set(['digging']);
    const items = buildToolDockItems([], DEFAULT_TOOL_DOCK_CATALOG, lazyIds, loadedIds);
    expect(items.find((i) => i.id === 'digging')).toMatchObject({ active: true, badge: 'Open' });
    expect(items.find((i) => i.id === 'world-markings')).toMatchObject({
      active: false,
      badge: 'Launch',
    });
    expect(items.find((i) => i.id === 'cairns')).toMatchObject({ active: false, badge: 'Enable' });
  });

  it('appends flags without duplicates and strips matching no-<flag> opt-outs', () => {
    expect(buildFlagEnableUrl('https://arcward.app/r/amber', 'photo-mode')).toBe(
      '/r/amber?flags=photo-mode',
    );
    expect(
      buildFlagEnableUrl(
        'https://arcward.app/r/amber?flags=ui-tool-dock,no-photo-mode',
        'photo-mode',
      ),
    ).toBe('/r/amber?flags=ui-tool-dock%2Cphoto-mode');
    expect(
      buildFlagEnableUrl('https://arcward.app/r/amber?flags=photo-mode,cairns', 'photo-mode'),
    ).toBe('/r/amber?flags=photo-mode%2Ccairns');
  });

  it('marks active flags as Open, clean-view as Toggle, and inactive flags as Enable', () => {
    const items = buildToolDockItems(['ui-tool-dock', 'photo-mode', 'interaction-v2']);
    expect(items.find((i) => i.id === 'photo-mode')).toMatchObject({ active: true, badge: 'Open' });
    expect(items.find((i) => i.id === 'cairns')).toMatchObject({ active: false, badge: 'Enable' });
    expect(items.find((i) => i.id === 'clean-view')).toMatchObject({
      active: true,
      badge: 'Toggle',
    });
  });
});

describe('attachToolDock lifecycle & routing', () => {
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  const origKeyboardEvent = globalThis.KeyboardEvent;

  afterEach(() => {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = origWin;
    if (origKeyboardEvent === undefined) {
      delete (globalThis as { KeyboardEvent?: unknown }).KeyboardEvent;
    } else {
      globalThis.KeyboardEvent = origKeyboardEvent;
    }
  });

  it('publishes catalog on start and READY replay, clicks active DOM triggers, navigates inactive flags, and cleans up', async () => {
    const docTarget = new EventTarget();
    const clicked: string[] = [];
    const fakeDoc = Object.assign(docTarget, {
      body: new EventTarget(),
      querySelector: (sel: string) =>
        sel === '[data-flag="photo-mode"]'
          ? {
              click: () => clicked.push(sel),
            }
          : null,
    });
    const fakeWin = { location: { href: 'https://arcward.app/r/solace?flags=ui-tool-dock' } };
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = fakeWin as unknown as Window & typeof globalThis;

    const published: ToolDockDetail[] = [];
    docTarget.addEventListener(TOOL_DOCK_EVENT, (e) => {
      published.push((e as CustomEvent<ToolDockDetail>).detail);
    });

    const navigate = vi.fn();
    const app = {
      flags: ['ui-tool-dock', 'photo-mode'],
      started: Promise.resolve(true),
    } as unknown as App;

    const detach = attachToolDock(app, { navigate });
    await app.started;
    await Promise.resolve();

    expect(published).toHaveLength(1);
    expect(published[0]?.active).toBe(true);
    expect(published[0]?.items.find((i) => i.id === 'photo-mode')?.active).toBe(true);

    // Late UI mount replay via TOOL_DOCK_READY_EVENT.
    docTarget.dispatchEvent(new CustomEvent(TOOL_DOCK_READY_EVENT));
    expect(published).toHaveLength(2);

    // Invoking active photo-mode clicks its live trigger without reloading.
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'photo-mode', flag: 'photo-mode', active: true },
      }),
    );
    expect(clicked).toEqual(['[data-flag="photo-mode"]']);
    expect(navigate).not.toHaveBeenCalled();

    // The /w/ umbrella can mount these after the dock published its catalog.
    for (const [id, selector] of [
      ['shared-directory', '.aw-sd-pill'],
      ['shared-edits', '.aw-se-pill'],
    ] as const) {
      fakeDoc.querySelector = (sel) =>
        sel === selector ? { click: () => clicked.push(sel) } : null;
      docTarget.dispatchEvent(
        new CustomEvent(TOOL_DOCK_ACTION_EVENT, { detail: { id, active: false } }),
      );
      expect(clicked.at(-1)).toBe(selector);
      expect(navigate).not.toHaveBeenCalled();
    }

    // Invoking inactive cairns navigates cleanly to enable ?flags=...,signal-cairns.
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'cairns', flag: 'signal-cairns', active: false },
      }),
    );
    expect(navigate).toHaveBeenCalledWith('/r/solace?flags=ui-tool-dock%2Csignal-cairns');

    // Teardown publishes dormant { active: false } cleanly.
    detach();
    expect(published.at(-1)).toEqual({ active: false, items: [] });
  });

  it('invokes in-page lazyLaunchers without page reload and refreshes badge state', async () => {
    const docTarget = new EventTarget();
    const fakeDoc = Object.assign(docTarget, {
      body: new EventTarget(),
      querySelector: () => null,
    });
    const fakeWin = { location: { href: 'https://arcward.app/r/solace' } };
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = fakeWin as unknown as Window & typeof globalThis;

    const published: ToolDockDetail[] = [];
    docTarget.addEventListener(TOOL_DOCK_EVENT, (e) => {
      published.push((e as CustomEvent<ToolDockDetail>).detail);
    });

    const loaded = new Set<string>();
    const navigate = vi.fn();
    const launchDig = vi.fn(async () => {
      loaded.add('digging');
      return true;
    });

    const app = {
      flags: [],
      started: Promise.resolve(true),
    } as unknown as App;

    const detach = attachToolDock(app, {
      navigate,
      lazyLaunchers: { digging: launchDig },
      isLazyLoaded: (id) => loaded.has(id),
    });
    await app.started;
    await Promise.resolve();

    expect(published[0]?.items.find((i) => i.id === 'digging')).toMatchObject({
      active: false,
      badge: 'Launch',
    });

    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'digging', flag: 'digging', active: false },
      }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(launchDig).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    expect(published.at(-1)?.items.find((i) => i.id === 'digging')).toMatchObject({
      active: true,
      badge: 'Open',
    });

    detach();
  });

  it('rejects prototype-inherited action details & lazyLaunchers, guards control-char/external flag URLs & isolates throwing hooks', async () => {
    // Control-char flags & unsafe external fallback hrefs never produce protocol-relative or external URLs.
    expect(buildFlagEnableUrl('https://evil.example/r/x', 'bad\x00flag')).toBe('/');
    expect(buildFlagEnableUrl('//evil.example/r/x', 'photo-mode')).toBe('/r/x?flags=photo-mode');

    const docTarget = new EventTarget();
    const fakeDoc = Object.assign(docTarget, {
      body: new EventTarget(),
      querySelector: () => {
        throw new Error('querySelector error');
      },
    });
    const fakeWin = {
      location: {
        href: 'https://arcward.app/r/solace',
        assign: vi.fn(),
      },
    };
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = fakeWin as unknown as Window & typeof globalThis;

    const navigate = vi.fn(() => {
      throw new Error('nav throw');
    });
    const app = {
      flags: [],
      started: Promise.resolve(true),
    } as unknown as App;

    const detach = attachToolDock(app, {
      navigate,
      catalog: [
        {
          id: 'toString',
          label: 'Proto Probe',
          description: 'Verifies Object.hasOwn on lazyLaunchers',
          category: 'settings',
          flag: 'cairns',
        },
      ],
      lazyLaunchers: {},
      isLazyLoaded: () => {
        throw new Error('probe throw');
      },
    });
    await app.started;
    await Promise.resolve();

    // Prototype-inherited detail.id is ignored cleanly.
    const protoDetail = Object.create({ id: 'toString', active: false });
    docTarget.dispatchEvent(new CustomEvent(TOOL_DOCK_ACTION_EVENT, { detail: protoDetail }));
    expect(navigate).not.toHaveBeenCalled();

    // Own id: 'toString' must NOT call Object.prototype.toString as a lazyLauncher; falls through to isolated navigate.
    expect(() =>
      docTarget.dispatchEvent(
        new CustomEvent(TOOL_DOCK_ACTION_EVENT, { detail: { id: 'toString', active: false } }),
      ),
    ).not.toThrow();
    expect(navigate).toHaveBeenCalledWith('/r/solace?flags=cairns');

    detach();
  });

  it('includes transit, lore-decoder, gear, system-space, and a11y-settings in the catalog with hotkey-first routing and selector fallback (#5006)', async () => {
    const byId = new Map(DEFAULT_TOOL_DOCK_CATALOG.map((e) => [e.id, e]));
    for (const [id, shortcut] of [
      ['transit', 'Z'],
      ['lore-decoder', 'Shift+L'],
      ['gear', 'Shift+G'],
      ['system-space', 'Shift+U'],
      ['a11y-settings', undefined],
    ] as const) {
      const entry = byId.get(id);
      expect(entry, id).toBeDefined();
      if (shortcut) expect(entry?.shortcut).toBe(shortcut);
    }

    const items = buildToolDockItems([
      'transit',
      'lore-decoder',
      'gear',
      'system-space',
      'a11y-settings',
    ]);
    for (const id of ['transit', 'lore-decoder', 'gear', 'system-space', 'a11y-settings']) {
      expect(items.find((i) => i.id === id)).toMatchObject({ active: true, badge: 'Open' });
    }

    class StubKeyboardEvent extends Event {
      readonly code: string;
      readonly key: string;
      readonly shiftKey: boolean;
      constructor(type: string, init: KeyboardEventInit = {}) {
        super(type, init);
        this.code = init.code ?? '';
        this.key = init.key ?? '';
        this.shiftKey = Boolean(init.shiftKey);
      }
    }
    globalThis.KeyboardEvent = StubKeyboardEvent as unknown as typeof KeyboardEvent;

    const docTarget = new EventTarget();
    const bodyTarget = new EventTarget();
    const dispatchedKeys: Array<{ code: string; key: string; shiftKey: boolean }> = [];
    const fallbackClicks: string[] = [];
    let transitDialogOpen = false;
    bodyTarget.addEventListener('keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      dispatchedKeys.push({ code: ke.code, key: ke.key, shiftKey: ke.shiftKey });
      if (ke.code === 'KeyZ' && !ke.shiftKey) transitDialogOpen = true;
    });
    const fakeDoc = Object.assign(docTarget, {
      body: bodyTarget,
      querySelector: (sel: string) => {
        if (sel === 'dialog.aw-transit-dialog[open]') return transitDialogOpen ? {} : null;
        if (sel === '[data-panel="script-decoder"] button.aw-decoder-open') {
          return { click: () => fallbackClicks.push(sel) };
        }
        return null;
      },
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = {
      location: { href: 'https://arcward.app/r/amber-hollow' },
    } as unknown as Window & typeof globalThis;

    const app = {
      flags: ['transit', 'lore-decoder', 'gear', 'system-space', 'a11y-settings'],
      started: Promise.resolve(true),
    } as unknown as App;
    const detach = attachToolDock(app);
    await app.started;
    await Promise.resolve();

    // When KeyZ controller handles the shortcut and opens dialog.aw-transit-dialog[open], no duplicate click occurs.
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'transit', flag: 'transit', active: true },
      }),
    );
    expect(dispatchedKeys).toEqual([{ code: 'KeyZ', key: 'z', shiftKey: false }]);
    expect(fallbackClicks).toEqual([]);

    // When a shortcut is not intercepted (UI-only harness), Shift+L still falls back cleanly to button click.
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'lore-decoder', flag: 'lore-decoder', active: true },
      }),
    );
    expect(dispatchedKeys.at(-1)).toEqual({ code: 'KeyL', key: 'L', shiftKey: true });
    expect(fallbackClicks).toEqual(['[data-panel="script-decoder"] button.aw-decoder-open']);

    detach();
  });

  it('routes all bare-/ tucked tools and Options arcward:open-tool requests in-page without reloads', async () => {
    const docTarget = new EventTarget();
    const dispatchedOpenEvents: string[] = [];
    const expectedPairs = [
      ['sound-mixer', 'sound-mixer', 'arcward:open-sound-mixer'],
      ['ring-minimap', 'ring-minimap', 'arcward:open-ring-minimap'],
      ['ring-atlas', 'ring-atlas', 'arcward:open-ring-atlas'],
      ['field-guide', 'field-guide', 'arcward:open-field-guide'],
      ['field-journal', 'field-journal', 'arcward:open-field-journal'],
      ['expedition-journal', 'expedition-journal', 'arcward:open-expedition-journal'],
      ['shared-edits', 'shared-edits', 'arcward:open-shared-edits'],
      ['live-presence', 'live-presence', 'arcward:open-live-presence'],
      ['world-lab', 'world-lab', 'arcward:open-world-lab'],
      ['artifacts', 'physical-artifacts', 'arcward:open-artifacts'],
      ['fauna', 'fauna', 'arcward:open-fauna-guide'],
      ['controls-guide', 'controls-guide', 'arcward:open-controls-guide'],
      ['cairns', 'signal-cairns', 'arcward:open-cairns'],
      ['seed-carrying', 'seed-carrying', 'arcward:open-seed-carrying'],
      ['signal-fires', 'signal-fires', 'arcward:open-signal-fires'],
      ['ring-of-the-day', 'ring-of-the-day', 'arcward:open-ring-of-the-day'],
      ['echo-stones', 'echo-stones', 'arcward:open-echo-stones'],
      ['flag-hub', 'flag-hub', 'arcward:open-flag-hub'],
      ['flight-autopilot', 'flight-autopilot', 'arcward:open-flight-autopilot'],
    ] as const;

    for (const [, , eventName] of expectedPairs) {
      docTarget.addEventListener(eventName, (ev) => {
        dispatchedOpenEvents.push(eventName);
        ev.preventDefault();
      });
    }

    const fakeDoc = Object.assign(docTarget, {
      body: new EventTarget(),
      querySelector: () => null,
    });
    const navigate = vi.fn();
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = {
      location: { href: 'https://arcward.app/' },
    } as unknown as Window & typeof globalThis;

    let publishedItems: ToolDockDetail['items'] = [];
    docTarget.addEventListener(TOOL_DOCK_EVENT, (ev) => {
      const detail = (ev as CustomEvent<ToolDockDetail>).detail;
      if (detail.active) publishedItems = detail.items;
    });

    const app = {
      flags: [],
      started: Promise.resolve(true),
    } as unknown as App;
    const detach = attachToolDock(app, {
      navigate,
      activeFlagNames: expectedPairs.map(([, flag]) => flag),
    });
    await app.started;
    await Promise.resolve();

    // Every tucked bare-/ tool appears in the published catalog with its exact flag.
    for (const [id, flag] of expectedPairs) {
      expect(publishedItems.find((item) => item.id === id)?.flag).toBe(flag);
      expect(publishedItems.find((item) => item.id === id)?.active).toBe(true);
    }

    // Dispatching Options' arcward:open-tool by id OR by flag opens in-page and calls preventDefault().
    for (const [id, flag, eventName] of expectedPairs) {
      const evById = new CustomEvent('arcward:open-tool', {
        cancelable: true,
        detail: { id, flag },
      });
      expect(docTarget.dispatchEvent(evById)).toBe(false);
      expect(dispatchedOpenEvents.at(-1)).toBe(eventName);
    }
    const evByFlagAlias = new CustomEvent('arcward:open-tool', {
      cancelable: true,
      detail: { id: 'signal-cairns', flag: 'signal-cairns' },
    });
    expect(docTarget.dispatchEvent(evByFlagAlias)).toBe(false);
    expect(dispatchedOpenEvents.at(-1)).toBe('arcward:open-cairns');

    // Inactive/unknown tool does NOT call preventDefault() so URL fallback stays intact.
    const evInactive = new CustomEvent('arcward:open-tool', {
      cancelable: true,
      detail: { id: 'photo-mode', flag: 'photo-mode' },
    });
    expect(docTarget.dispatchEvent(evInactive)).toBe(true);
    expect(navigate).not.toHaveBeenCalled();

    detach();
  });

  it('includes Quiet Wonder discovery goals (vista-hunts, first-lap, waypoints) and opt-in arch-telescope in catalog (#5375)', () => {
    const byId = new Map(DEFAULT_TOOL_DOCK_CATALOG.map((e) => [e.id, e]));
    expect(byId.get('vista-hunts')).toMatchObject({
      category: 'explore',
      flag: 'vista-hunts',
      openEvent: 'arcward:open-vista-hunts',
    });
    expect(byId.get('first-lap')).toMatchObject({
      category: 'explore',
      flag: 'first-lap',
      openEvent: 'arcward:open-first-lap',
    });
    expect(byId.get('waypoints')).toMatchObject({
      category: 'explore',
      flag: 'waypoints',
      shortcut: 'Alt+Shift+,',
    });
    expect(byId.get('arch-telescope')).toMatchObject({
      category: 'explore',
      flag: 'arch-telescope',
      shortcut: '.',
    });

    const onBareItems = buildToolDockItems(['vista-hunts', 'first-lap']);
    expect(onBareItems.find((i) => i.id === 'vista-hunts')).toMatchObject({
      active: true,
      badge: 'Open',
    });
    expect(onBareItems.find((i) => i.id === 'first-lap')).toMatchObject({
      active: true,
      badge: 'Open',
    });
    expect(onBareItems.find((i) => i.id === 'arch-telescope')).toMatchObject({
      active: false,
      badge: 'Enable',
    });
  });

  it('routes open-vista-hunts and open-first-lap in-page cleanly without reloads (#5375)', async () => {
    const docTarget = new EventTarget();
    const opened: string[] = [];
    for (const evName of ['arcward:open-vista-hunts', 'arcward:open-first-lap']) {
      docTarget.addEventListener(evName, (ev) => {
        opened.push(evName);
        ev.preventDefault();
      });
    }
    const fakeDoc = Object.assign(docTarget, {
      body: new EventTarget(),
      querySelector: () => null,
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = {
      location: { href: 'https://arcward.app/' },
    } as unknown as Window & typeof globalThis;

    const navigate = vi.fn();
    const app = { flags: [], started: Promise.resolve(true) } as unknown as App;
    const detach = attachToolDock(app, {
      navigate,
      activeFlagNames: ['vista-hunts', 'first-lap'],
    });
    await app.started;
    await Promise.resolve();

    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'vista-hunts', flag: 'vista-hunts', active: true },
      }),
    );
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'first-lap', flag: 'first-lap', active: true },
      }),
    );
    expect(opened).toEqual(['arcward:open-vista-hunts', 'arcward:open-first-lap']);
    expect(navigate).not.toHaveBeenCalled();

    detach();
  });

  it('advertises field-guide as Launch on bare / and respects no-field-guide / -field-guide opt-outs (#6445)', async () => {
    const docTarget = new EventTarget();
    const fakeDoc = Object.assign(docTarget, {
      body: new EventTarget(),
      querySelector: () => null,
    });
    globalThis.document = fakeDoc as unknown as Document;
    globalThis.window = {
      location: { href: 'https://arcward.app/r/solace' },
    } as unknown as Window & typeof globalThis;

    const published: ToolDockDetail[] = [];
    docTarget.addEventListener(TOOL_DOCK_EVENT, (ev) => {
      const detail = (ev as CustomEvent<ToolDockDetail>).detail;
      if (detail.active) published.push(detail);
    });

    const bareApp = { flags: [], started: Promise.resolve(true) } as unknown as App;
    const detachBare = attachToolDock(bareApp);
    await bareApp.started;
    await Promise.resolve();
    for (const flagName of ['field-guide', 'seed-carrying', 'ring-of-the-day'] as const) {
      expect(published.at(-1)?.items.find((i) => i.id === flagName)).toMatchObject({
        active: false,
        badge: 'Launch',
      });
    }
    expect(published.at(-1)?.items.find((i) => i.id === 'signal-fires')).toMatchObject({
      active: false,
      badge: 'Enable',
    });
    detachBare();

    for (const optOut of ['no-field-guide', '-field-guide']) {
      const navigate = vi.fn();
      const optedOutApp = {
        flags: [optOut],
        started: Promise.resolve(true),
      } as unknown as App;
      const detachOptOut = attachToolDock(optedOutApp, { navigate });
      await optedOutApp.started;
      await Promise.resolve();
      expect(published.at(-1)?.items.find((i) => i.id === 'field-guide')).toMatchObject({
        active: false,
        badge: 'Enable',
      });
      docTarget.dispatchEvent(
        new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
          detail: { id: 'field-guide', flag: 'field-guide', active: false },
        }),
      );
      expect(navigate).toHaveBeenCalledWith('/r/solace?flags=field-guide');
      detachOptOut();
    }
  });
});
