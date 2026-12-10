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

  afterEach(() => {
    if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else globalThis.document = origDoc;
    if (origWin === undefined) delete (globalThis as { window?: unknown }).window;
    else globalThis.window = origWin;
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

    // Invoking inactive cairns navigates cleanly to enable ?flags=...,cairns.
    docTarget.dispatchEvent(
      new CustomEvent(TOOL_DOCK_ACTION_EVENT, {
        detail: { id: 'cairns', flag: 'cairns', active: false },
      }),
    );
    expect(navigate).toHaveBeenCalledWith('/r/solace?flags=ui-tool-dock%2Ccairns');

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
});
