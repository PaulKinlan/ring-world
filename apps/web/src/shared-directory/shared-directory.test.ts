// Node unit tests for `?flags=shared-directory` — Shared-Worlds Active Directory & Join Modal.
import { ringSpecFromSeed } from '@arcward/ringspec';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import sharedDirectoryFlag, { SHARED_DIRECTORY_FLAG } from '../flags/shared-directory.ts';
import { attachSharedDirectory } from './boot.ts';
import {
  buildJoinSharedWorldUrl,
  buildMcpJoinCliCommand,
  fetchSharedDirectory,
  filterSharedDirectoryEntries,
  formatRelativeActivity,
  hasBlockingModalDialog,
  hasCuratedDirectoryGenerator,
  isCleanViewActive,
  isSafeRelativeUrl,
  isSharedWorldPath,
  JOIN_WORLD_FLAGS,
  parseDirectoryResponse,
  resolveDirectoryGeneratorLabel,
  resolveDirectoryOptionBBandPairs,
  SHARED_DIRECTORY_FILTERS,
  SHARED_DIRECTORY_HOTKEY_CODE,
  type SharedDirectoryEntry,
  sanitizeRingSlug,
  shouldHandleSharedDirectoryEscape,
  shouldToggleSharedDirectoryKey,
} from './model.ts';

function makeFakeApp(): App {
  return {
    spec: ringSpecFromSeed(77n, 'small').spec,
    flags: [SHARED_DIRECTORY_FLAG],
    exitPointerLock: vi.fn(),
  } as unknown as App;
}

describe('shared-directory model, URL sanitization & parser (?flags=shared-directory)', () => {
  it('sanitizes ring slugs, rejects unsafe/protocol-relative URLs, and builds Join World links', () => {
    expect(isSharedWorldPath('/w/aurora-ridge')).toBe(true);
    expect(isSharedWorldPath('/r/solo-ring')).toBe(false);

    expect(sanitizeRingSlug('  Aurora Ridge!!  ')).toBe('aurora-ridge');
    expect(sanitizeRingSlug('___')).toBeNull();
    expect(sanitizeRingSlug('a'.repeat(65))).toBeNull();

    expect(isSafeRelativeUrl('/w/aurora-ridge?flags=live-presence')).toBe(true);
    expect(isSafeRelativeUrl('//evil.example/w/ring')).toBe(false);
    expect(isSafeRelativeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeRelativeUrl('https://evil.example/w/ring')).toBe(false);
    expect(isSafeRelativeUrl('/w/ring\nHeader: bad')).toBe(false);

    expect(buildJoinSharedWorldUrl('Crimson Bay')).toBe(`/w/crimson-bay?flags=${JOIN_WORLD_FLAGS}`);
    expect(buildJoinSharedWorldUrl('   ')).toBeNull();
  });

  it('parses, deduplicates, and sorts /_/w/directory responses by lastActivityMs', () => {
    const entries = parseDirectoryResponse({
      worlds: [
        {
          ringKey: 'Older-Ring',
          worldOpCount: 12,
          editOpCount: 3,
          regionCount: 2,
          lastActivityMs: 1_700_000_000_000,
          hasAgentActivity: false,
        },
        {
          ringKey: 'Active_Habitat',
          worldOpCount: 40,
          editOpCount: 18,
          regionCount: 5,
          lastActivityMs: 1_700_005_000_000,
          hasAgentActivity: true,
        },
        {
          ringKey: 'older-ring',
          worldOpCount: 14,
          editOpCount: 4,
          regionCount: 3,
          lastActivityMs: 1_700_001_000_000,
          hasAgentActivity: true,
        },
        { ringKey: '!!!', worldOpCount: 1 },
      ],
    });

    expect(entries).toHaveLength(2);
    expect(entries[0]?.ringKey).toBe('active-habitat');
    expect(entries[0]?.hasAgentActivity).toBe(true);
    expect(entries[0]?.editOpCount).toBe(18);
    expect(entries[1]?.ringKey).toBe('older-ring');
    expect(entries[1]?.worldOpCount).toBe(14);

    const now = 1_700_010_000_000;
    expect(formatRelativeActivity(now - 20_000, now)).toBe('just now');
    expect(formatRelativeActivity(now - 180_000, now)).toBe('3m ago');
    expect(formatRelativeActivity(now - 7_200_000, now)).toBe('2h ago');
    expect(formatRelativeActivity(now - 172_800_000, now)).toBe('2d ago');
  });

  it('handles 200, 503, and offline fetch failures gracefully without throwing', async () => {
    const okFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            worlds: [
              {
                ringKey: 'dawn-arch',
                worldOpCount: 7,
                editOpCount: 2,
                regionCount: 1,
                lastActivityMs: 1_700_000_000_000,
                hasAgentActivity: true,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    ) as unknown as typeof fetch;

    const ok = await fetchSharedDirectory({ fetchFn: okFetch, limit: 20 });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.entries[0]?.ringKey).toBe('dawn-arch');
    expect(okFetch).toHaveBeenCalledWith('/_/w/directory?limit=20', expect.any(Object));

    const errFetch = vi.fn(
      async () => new Response('down', { status: 503 }),
    ) as unknown as typeof fetch;
    const fail = await fetchSharedDirectory({ fetchFn: errFetch });
    expect(fail.ok).toBe(false);
    if (!fail.ok) expect(fail.status).toBe(503);

    const netFetch = vi.fn(async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    const netFail = await fetchSharedDirectory({ fetchFn: netFetch });
    expect(netFail.ok).toBe(false);
  });
});

describe('shared-directory privacy discipline, Alt+Shift+7 guards & lazy flag', () => {
  it('makes ZERO automatic network requests on /r/ until refresh(), and auto-fetches on /w/ open', async () => {
    const fetchFn = vi.fn(
      async () => new Response(JSON.stringify({ worlds: [] }), { status: 200 }),
    ) as unknown as typeof fetch;

    // Private /r/ world: opening never fetches automatically.
    const priv = attachSharedDirectory(makeFakeApp(), { pathname: '/r/solo', fetchFn });
    expect(priv.isSharedWorld).toBe(false);
    expect(priv.loadState).toBe('consent');
    priv.setOpen(true);
    expect(fetchFn).not.toHaveBeenCalled();
    await priv.refresh();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(priv.loadState).toBe('loaded');
    priv.stop();

    // Shared /w/ world: stays quiet at boot, then auto-fetches when opened.
    const sharedFetch = vi.fn(
      async () => new Response(JSON.stringify({ worlds: [] }), { status: 200 }),
    ) as unknown as typeof fetch;
    const pub = attachSharedDirectory(makeFakeApp(), {
      pathname: '/w/aurora',
      fetchFn: sharedFetch,
    });
    expect(pub.isSharedWorld).toBe(true);
    expect(sharedFetch).not.toHaveBeenCalled();
    pub.setOpen(true);
    await Promise.resolve();
    expect(sharedFetch).toHaveBeenCalledTimes(1);
    pub.stop();
  });

  it('guards collision-free Alt+Shift+7 and registers the lazy FeatureFlag', () => {
    expect(
      shouldToggleSharedDirectoryKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        code: SHARED_DIRECTORY_HOTKEY_CODE,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(true);

    expect(
      shouldToggleSharedDirectoryKey({
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        code: SHARED_DIRECTORY_HOTKEY_CODE,
        target: {},
      } as unknown as KeyboardEvent),
    ).toBe(false);

    expect(sharedDirectoryFlag.name).toBe(SHARED_DIRECTORY_FLAG);
    expect(sharedDirectoryFlag.task).toBe('shared-worlds-directory');
    expect(typeof sharedDirectoryFlag.apply).toBe('function');
  });

  it('enforces #2678/#5106 Clean View (html.aw-clean), IME 229, ARIA/text-node/activeElement, modal & capture Escape guards', () => {
    const baseToggle = {
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 55,
      defaultPrevented: false,
      code: SHARED_DIRECTORY_HOTKEY_CODE,
      target: {},
    } as unknown as KeyboardEvent;

    expect(
      shouldToggleSharedDirectoryKey({ ...baseToggle, defaultPrevented: true } as KeyboardEvent),
    ).toBe(false);
    expect(shouldToggleSharedDirectoryKey({ ...baseToggle, keyCode: 229 } as KeyboardEvent)).toBe(
      false,
    );
    expect(
      shouldToggleSharedDirectoryKey({
        ...baseToggle,
        composedPath: () => [{ getAttribute: () => 'searchbox' }],
      } as unknown as KeyboardEvent),
    ).toBe(false);
    expect(
      shouldToggleSharedDirectoryKey({
        ...baseToggle,
        target: { nodeType: 3, parentElement: { contentEditable: 'plaintext-only' } },
      } as unknown as KeyboardEvent),
    ).toBe(false);
    expect(
      shouldToggleSharedDirectoryKey(baseToggle, {
        activeElement: { getAttribute: () => 'combobox' },
      } as unknown as Document),
    ).toBe(false);
    expect(
      shouldToggleSharedDirectoryKey(baseToggle, {
        documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      } as unknown as Document),
    ).toBe(false);
    expect(
      shouldToggleSharedDirectoryKey(baseToggle, {
        querySelector: (sel: string) =>
          sel.includes('aria-modal="true"') ? ({} as Element) : null,
      } as unknown as Document),
    ).toBe(false);

    // isCleanViewActive tolerates throwing stubs & detects both html.aw-clean and .aw-ui.aw-clean.
    expect(
      isCleanViewActive({
        documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      } as unknown as Document),
    ).toBe(true);
    expect(
      isCleanViewActive({
        querySelector: () => {
          throw new Error('stub');
        },
      } as unknown as Document),
    ).toBe(false);

    // Own dialog does not self-block Escape, while another open modal or ARIA modal does.
    const ownDlg = { id: 'own' } as unknown as Element;
    const otherModal = { id: 'other' } as unknown as Element;
    expect(
      hasBlockingModalDialog({ querySelectorAll: () => [ownDlg] } as unknown as Document, ownDlg),
    ).toBe(false);
    expect(
      hasBlockingModalDialog(
        { querySelectorAll: () => [ownDlg, otherModal] } as unknown as Document,
        ownDlg,
      ),
    ).toBe(true);

    const baseEsc = {
      key: 'Escape',
      code: 'Escape',
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 27,
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      target: {},
    } as unknown as KeyboardEvent;
    expect(shouldHandleSharedDirectoryEscape(baseEsc, undefined, ownDlg)).toBe(true);
    expect(
      shouldHandleSharedDirectoryEscape({ ...baseEsc, defaultPrevented: true } as KeyboardEvent),
    ).toBe(false);
    expect(shouldHandleSharedDirectoryEscape({ ...baseEsc, repeat: true } as KeyboardEvent)).toBe(
      false,
    );
    expect(shouldHandleSharedDirectoryEscape({ ...baseEsc, shiftKey: true } as KeyboardEvent)).toBe(
      false,
    );
    expect(shouldHandleSharedDirectoryEscape({ ...baseEsc, keyCode: 229 } as KeyboardEvent)).toBe(
      false,
    );
    expect(
      shouldHandleSharedDirectoryEscape(baseEsc, {
        activeElement: { tagName: 'INPUT' },
      } as unknown as Document),
    ).toBe(false);
    expect(
      shouldHandleSharedDirectoryEscape(baseEsc, {
        documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
      } as unknown as Document),
    ).toBe(false);

    // Live capture-phase DOM wiring checks html.aw-clean CSS rule + never steals Escape/focus in Clean View.
    let styleCss = '';
    let pillFocusCount = 0;
    let cleanHtml = false;
    const listeners: Array<(ev: KeyboardEvent) => void> = [];
    const makeEl = (tag: string) => {
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        dataset: {},
        textContent: '',
        hidden: false,
        open: false,
        firstChild: null,
        setAttribute: () => {},
        removeAttribute: () => {},
        addEventListener: () => {},
        remove: () => {},
        append: () => {},
        appendChild: (c: { textContent?: string }) => {
          if (tag === 'head' && typeof c.textContent === 'string') styleCss = c.textContent;
          return c;
        },
        focus: () => {
          if (tag === 'button' && el.className === 'aw-sd-pill') pillFocusCount++;
        },
      };
      return el;
    };
    const fakeDoc = {
      head: makeEl('head'),
      body: makeEl('body'),
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' && cleanHtml } },
      activeElement: null as unknown,
      getElementById: () => null,
      createElement: (tag: string) => makeEl(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
      dispatchEvent: () => true,
    } as unknown as Document;
    const fakeWin = {
      location: { pathname: '/r/solo', assign: () => {} },
      addEventListener: (_t: string, fn: (ev: KeyboardEvent) => void) => listeners.push(fn),
      removeEventListener: () => {},
    } as unknown as Window;

    const ctrl = attachSharedDirectory(makeFakeApp(), { doc: fakeDoc, win: fakeWin });
    expect(styleCss).toContain('html.aw-clean .aw-sd-host');
    expect(styleCss).toContain('body:has(.aw-ui.aw-clean) .aw-sd-host');

    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    cleanHtml = true;
    const preventClean = vi.fn();
    listeners[0]?.({
      ...baseEsc,
      preventDefault: preventClean,
      stopPropagation: vi.fn(),
    } as KeyboardEvent);
    expect(ctrl.open).toBe(true);
    expect(preventClean).not.toHaveBeenCalled();
    expect(pillFocusCount).toBe(0);

    cleanHtml = false;
    const preventOk = vi.fn();
    listeners[0]?.({
      ...baseEsc,
      preventDefault: preventOk,
      stopPropagation: vi.fn(),
    } as KeyboardEvent);
    expect(ctrl.open).toBe(false);
    expect(preventOk).toHaveBeenCalledTimes(1);
    expect(pillFocusCount).toBe(1);
    ctrl.stop();
  });

  it('supports habitat/generator badges, all 4 filter chips + search query, and safe 1-click MCP Join CLI copy (v2)', async () => {
    expect(SHARED_DIRECTORY_FILTERS.map((f) => f.id)).toEqual([
      'all',
      'open-rings',
      'oneill-cylinders',
      'with-activity',
    ]);
    expect(resolveDirectoryGeneratorLabel('karst-towers-v1')).toBe('Karst Towers');
    expect(resolveDirectoryGeneratorLabel('braided-delta-v1')).toBe('Braided Delta');
    expect(resolveDirectoryGeneratorLabel('fist-of-god-v1')).toBe('Fist-of-God Spire');
    expect(resolveDirectoryGeneratorLabel('custom-exo-arch-v2')).toBe('Custom Exo Arch');
    const inferredFist = parseDirectoryResponse({
      worlds: [{ ringKey: 'fist-of-god-ridge', worldOpCount: 3 }],
    });
    expect(inferredFist[0]?.generatorId).toBe('fist-of-god-v1');
    expect(inferredFist[0]?.generatorLabel).toBe('Fist-of-God Spire');

    // Safe MCP Join CLI builder validates ringKey & origin strictly.
    expect(buildMcpJoinCliCommand('Island-Three-Banded', 'https://arcward.app/')).toBe(
      'node tools/mcp-explorer/src/cli.ts explore --url https://arcward.app/mcp --ring island-three-banded --world-mode shared',
    );
    expect(buildMcpJoinCliCommand('solstice-bay', 'http://localhost:8787')).toBe(
      'node tools/mcp-explorer/src/cli.ts explore --url http://localhost:8787/mcp --ring solstice-bay --world-mode shared',
    );
    expect(buildMcpJoinCliCommand('solstice-bay', 'javascript:evil;rm -rf /')).toBe(
      'node tools/mcp-explorer/src/cli.ts explore --url https://arcward.app/mcp --ring solstice-bay --world-mode shared',
    );
    expect(buildMcpJoinCliCommand('   ')).toBeNull();

    // Parses both minimal legacy payloads and rich habitat/generator collector payloads cleanly.
    const entries = parseDirectoryResponse({
      worlds: [
        {
          ringKey: 'solstice-bay',
          worldOpCount: 12,
          editOpCount: 3,
          regionCount: 2,
          lastActivityMs: 1_700_005_000_000,
          hasAgentActivity: true,
        },
        {
          ringKey: 'island-three-banded',
          ends: 'caps',
          bands: 6,
          generator: 'oneill-banded-v1',
          worldOpCount: 5,
          editOpCount: 2,
          regionCount: 1,
          lastActivityMs: 1_700_004_000_000,
          agentOpCount: 4,
        },
        {
          ringKey: 'deep-cylinder-quiet',
          ends: 'caps',
          bands: 1,
          radiusM: 8_000,
          generator: 'oneill-habitat-v1',
          worldOpCount: 0,
          editOpCount: 0,
          regionCount: 0,
          lastActivityMs: 1_700_001_000_000,
          hasAgentActivity: false,
        },
        {
          ringKey: 'karst-mist-valley',
          worldOpCount: 0,
          editOpCount: 0,
          regionCount: 0,
          lastActivityMs: 1_700_000_000_000,
          hasAgentActivity: false,
        },
      ],
    });

    expect(entries.map((e) => [e.ringKey, e.habitatClass, e.generatorId, e.isCylinder])).toEqual([
      ['solstice-bay', 'Open Ring', 'ring-v1', false],
      ['island-three-banded', 'Island Three', 'oneill-banded-v1', true],
      ['deep-cylinder-quiet', 'Deep Cylinder', 'oneill-habitat-v1', true],
      ['karst-mist-valley', 'Open Ring', 'karst-towers-v1', false],
    ]);
    expect(entries[1]?.hasAgentActivity).toBe(true);

    expect(
      filterSharedDirectoryEntries(entries, { filter: 'open-rings' }).map((e) => e.ringKey),
    ).toEqual(['solstice-bay', 'karst-mist-valley']);
    expect(
      filterSharedDirectoryEntries(entries, { filter: 'oneill-cylinders' }).map((e) => e.ringKey),
    ).toEqual(['island-three-banded', 'deep-cylinder-quiet']);
    expect(
      filterSharedDirectoryEntries(entries, { filter: 'with-activity' }).map((e) => e.ringKey),
    ).toEqual(['solstice-bay', 'island-three-banded']);
    expect(
      filterSharedDirectoryEntries(entries, { filter: 'all', query: 'karst' }).map(
        (e) => e.ringKey,
      ),
    ).toEqual(['karst-mist-valley']);
    expect(
      filterSharedDirectoryEntries(entries, {
        filter: 'oneill-cylinders',
        query: 'deep cylinder',
      }).map((e) => e.ringKey),
    ).toEqual(['deep-cylinder-quiet']);

    // Controller filtering & 1-click Copy MCP Join CLI test seam.
    const copied: string[] = [];
    const fetchFn = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            worlds: [
              {
                ringKey: 'solstice-bay',
                worldOpCount: 8,
                editOpCount: 2,
                regionCount: 2,
                lastActivityMs: 1_700_005_000_000,
                hasAgentActivity: true,
              },
              {
                ringKey: 'island-three-banded',
                ends: 'caps',
                bands: 6,
                generator: 'oneill-banded-v1',
                worldOpCount: 4,
                editOpCount: 1,
                regionCount: 1,
                lastActivityMs: 1_700_004_000_000,
                hasAgentActivity: false,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    ) as unknown as typeof fetch;

    const ctrl = attachSharedDirectory(makeFakeApp(), {
      pathname: '/w/solstice-bay',
      fetchFn,
      copyText: async (text) => {
        copied.push(text);
      },
    });
    await ctrl.refresh();
    expect(ctrl.filteredEntries).toHaveLength(2);
    ctrl.setFilter('oneill-cylinders');
    expect(ctrl.filter).toBe('oneill-cylinders');
    expect(ctrl.filteredEntries.map((e) => e.ringKey)).toEqual(['island-three-banded']);
    ctrl.setSearchQuery('banded');
    expect(ctrl.searchQuery).toBe('banded');
    expect(ctrl.filteredEntries).toHaveLength(1);

    expect(await ctrl.copyMcpJoinCommand('island-three-banded')).toBe(true);
    expect(copied).toEqual([
      'node tools/mcp-explorer/src/cli.ts explore --url https://arcward.app/mcp --ring island-three-banded --world-mode shared',
    ]);
    ctrl.stop();
  });

  it('injects #5106-clean :has() top-center yield rules beneath .aw-oneill-pill and .aw-first-light (#3087)', () => {
    const styles: Array<{ id: string; textContent: string; remove: () => void }> = [];
    const fakeDoc = {
      head: {
        appendChild(node: { id: string; textContent: string; remove: () => void }) {
          styles.push(node);
          return node;
        },
      },
      body: {
        appendChild() {},
      },
      getElementById(id: string) {
        return styles.find((s) => s.id === id) ?? null;
      },
      createElement(tag: string) {
        const el = {
          tagName: tag.toUpperCase(),
          id: '',
          className: '',
          textContent: '',
          dataset: {} as Record<string, string>,
          attributes: {} as Record<string, string>,
          hidden: false,
          open: false,
          type: '',
          value: '',
          disabled: false,
          setAttribute(k: string, v: string) {
            this.attributes[k] = v;
          },
          getAttribute(k: string) {
            return this.attributes[k] ?? null;
          },
          removeAttribute(k: string) {
            delete this.attributes[k];
          },
          addEventListener() {},
          removeEventListener() {},
          append() {},
          appendChild() {},
          replaceChildren() {},
          focus() {},
          remove() {
            const idx = styles.indexOf(this as unknown as (typeof styles)[number]);
            if (idx >= 0) styles.splice(idx, 1);
          },
        };
        return el;
      },
    } as unknown as Document;

    const ctrl = attachSharedDirectory(makeFakeApp(), {
      doc: fakeDoc,
      pathname: '/r/private-ring',
    });

    const sheet = styles.find((s) => s.id === 'aw-shared-directory-styles');
    expect(sheet).toBeDefined();
    const css = sheet?.textContent ?? '';
    expect(css).toContain('top: 60px;');
    expect(css).toContain('body:has(.aw-oneill-pill:not([hidden])) .aw-sd-host');
    expect(css).toContain('body:has(.aw-first-light:not([hidden])) .aw-sd-host');
    expect(css).toContain('top: 108px;');
    expect(css).toContain(
      'body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])) .aw-sd-host',
    );
    expect(css).toContain('top: 152px;');
    expect(css).not.toContain('!important');

    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    ctrl.stop();
    expect(ctrl.open).toBe(false);
    expect(styles).toHaveLength(0);
  });

  it('v3: covers 26/26 live generators (Object.hasOwn-safe + specific slug tokens + 27+ fallback), Option B band pairs, and body.aw-clean guard', () => {
    const liveIds = listWorldGenerators().map((g) => g.id);
    expect(liveIds.length).toBeGreaterThanOrEqual(26);
    for (const id of liveIds) {
      expect(hasCuratedDirectoryGenerator(id), `missing curated directory generator ${id}`).toBe(
        true,
      );
      const label = resolveDirectoryGeneratorLabel(id);
      expect(typeof label).toBe('string');
      expect(label.length).toBeGreaterThan(2);
    }

    // Prototype safety & deterministic 27+ fallback.
    expect(hasCuratedDirectoryGenerator('toString')).toBe(false);
    expect(hasCuratedDirectoryGenerator('constructor')).toBe(false);
    expect(hasCuratedDirectoryGenerator('__proto__')).toBe(false);
    expect(typeof resolveDirectoryGeneratorLabel('toString')).toBe('string');
    expect(resolveDirectoryGeneratorLabel('toString')).toBe('Tostring');
    expect(resolveDirectoryGeneratorLabel('future-glacier-arch-v1')).toBe('Future Glacier Arch');

    // Specific slug inference picks bioluminescent-fjords-v1 & redwood-calderas-v1 over generic fjord/caldera.
    const parsed = parseDirectoryResponse({
      worlds: [
        { ringKey: 'bioluminescent-fjord-bay', worldOpCount: 3, editOpCount: 1, regionCount: 1 },
        { ringKey: 'redwood-caldera-camp', worldOpCount: 2, editOpCount: 0, regionCount: 1 },
        { ringKey: 'sea-stack-cove', worldOpCount: 1, editOpCount: 0, regionCount: 1 },
        { ringKey: 'cenote-sanctuary', worldOpCount: 1, editOpCount: 0, regionCount: 1 },
        { ringKey: 'mangrove-estuary', worldOpCount: 1, editOpCount: 0, regionCount: 1 },
        { ringKey: 'obsidian-ridge', worldOpCount: 1, editOpCount: 0, regionCount: 1 },
      ],
    });
    expect(parsed.map((e) => e.generatorId).sort()).toEqual([
      'bioluminescent-fjords-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
      'redwood-calderas-v1',
      'sea-stacks-v1',
    ]);

    // Option B band-pair normalization: defaulted oneill-banded-v1 -> 3, explicit bands:1 -> 0, open ring -> 0.
    expect(resolveDirectoryOptionBBandPairs({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(
      3,
    );
    expect(
      resolveDirectoryOptionBBandPairs({ ends: 'caps', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(3);
    expect(
      resolveDirectoryOptionBBandPairs({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' }),
    ).toBe(0);
    expect(
      resolveDirectoryOptionBBandPairs({ ends: 'rim', bands: 6, generator: 'oneill-banded-v1' }),
    ).toBe(0);

    // body.aw-clean Clean View detection.
    const bodyCleanDoc = {
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelector: () => null,
    } as unknown as Document;
    expect(isCleanViewActive(bodyCleanDoc)).toBe(true);
  });

  it('hardens directory prototype safety, C0/C1 URL controls, NaN limit/nowMs, and error body cancel', async () => {
    const inheritedEntry = Object.create({ ringKey: 'proto-ring', worldOpCount: 5 });
    expect(parseDirectoryResponse({ worlds: [inheritedEntry, ['array-entry']] })).toEqual([]);
    expect(isSafeRelativeUrl('/w/dawn\u0007arc')).toBe(false);
    expect(isSafeRelativeUrl('/w/dawn\u0085arc')).toBe(false);
    expect(formatRelativeActivity(10_000, Number.NaN)).toBe('recently');
    expect(
      filterSharedDirectoryEntries(null as unknown as readonly SharedDirectoryEntry[]),
    ).toEqual([]);

    const cancelSpy = vi.fn(async () => {});
    let fetchedUrl = '';
    const res = await fetchSharedDirectory({
      endpoint: 'javascript:alert(1)',
      limit: Number.NaN,
      fetchFn: (async (url: RequestInfo | URL) => {
        fetchedUrl = String(url);
        return {
          ok: false,
          status: 503,
          body: { cancel: cancelSpy },
        } as unknown as Response;
      }) as unknown as typeof fetch,
    });
    expect(res.ok).toBe(false);
    expect(fetchedUrl).toBe('/_/w/directory?limit=20');
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it('parses canonicalRingKey and explorerCount fields (defaulting to 0 when omitted or malformed)', () => {
    const entries = parseDirectoryResponse({
      worlds: [
        {
          ringKey: '1-dev:0123456789abcdef:fedcba9876543210',
          worldOpCount: 2,
          editOpCount: 1,
          regionCount: 1,
          lastActivityMs: 1_700_000_005_000,
          explorerCount: 4,
        },
        {
          ringKey: 'human-plus-agent',
          worldOpCount: 1,
          humanCount: 2,
          agentCount: 1,
          lastActivityMs: 1_700_000_004_000,
        },
        {
          ringKey: 'quiet-world',
          worldOpCount: 1,
          explorerCount: -3,
          lastActivityMs: 1_700_000_003_000,
        },
      ],
    });
    expect(entries).toHaveLength(3);
    expect(entries[0]?.canonicalRingKey).toBe('1-dev:0123456789abcdef:fedcba9876543210');
    expect(entries[0]?.explorerCount).toBe(4);
    expect(entries[1]?.explorerCount).toBe(3);
    expect(entries[2]?.explorerCount).toBe(0);
  });
});
