import { describe, expect, it } from 'vitest';
import { FLAG_HUB_CSS } from './panel.ts';
import {
  applyPresetToFlags,
  FLAG_HUB_CATALOG,
  FLAG_HUB_CONTROLS,
  FLAG_HUB_FLAG,
  FLAG_HUB_MILESTONES,
  FLAG_HUB_PRESETS,
  FLAG_HUB_WORKBENCHES,
  formatFlagsQuery,
  MAX_FLAG_HUB_ITEMS,
  MAX_FLAG_HUB_TEXT_LEN,
  matchingPresetId,
  normalizeFlagHubDetail,
  normalizeFlagList,
  normalizeFlagToken,
  parseFlagsQuery,
  sanitizeWorkbenchHref,
  toggleFlagInList,
} from './types.ts';

describe('ui-flag-hub types & flag list helpers', () => {
  it('covers all 5 required milestones, newly shipped M2-M6 flags, and preset bundles cleanly', () => {
    const coreMilestones = FLAG_HUB_MILESTONES.filter((m) => m.id !== 'other');
    expect(coreMilestones.map((m) => m.id)).toEqual([
      'm2-craft-audio',
      'm3-living-ring',
      'm4-transit-lore-building',
      'm5-survival-inventory',
      'm6-beyond-ring',
    ]);
    for (const m of coreMilestones) {
      const entries = FLAG_HUB_CATALOG.filter((e) => e.milestone === m.id);
      expect(entries.length).toBeGreaterThanOrEqual(8);
    }
    const ids = FLAG_HUB_CATALOG.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(FLAG_HUB_FLAG);
    for (const entry of FLAG_HUB_CATALOG) {
      expect(entry.label.trim().length).toBeGreaterThan(0);
      expect(entry.description.trim().length).toBeGreaterThan(0);
    }
    for (const required of [
      'craft',
      'models',
      'chord-drive',
      'digging',
      'arch-sightlines',
      'gear',
      'audio-stings',
      'audio-soundscape',
      'audio-ambience',
      'fauna',
      'ecology',
      'caves-lighting',
      'underground-caves',
      'lore-decoder',
      'transit',
      'building',
      'survival',
      'signal-cairns',
      'echo-stones',
      'world-markings',
      'weather',
      'weather-precip',
      'terminator-weather',
      'overview-plants',
      'render-hifi',
      'atmo-hifi',
      'shader-debug',
      'system-space',
      'a11y-settings',
      'ui-survey-callouts',
      'mobile-shell',
    ]) {
      expect(ids).toContain(required);
    }
    expect(FLAG_HUB_PRESETS.map((p) => p.label)).toEqual([
      'M2 Models & Landmarks',
      'M3 Living Ring',
      'M4 Shared Worlds & Transit',
      'M5 Survival & Survey Visor',
      'M6 Beyond the Ring',
      'All M2–M6 Showcase',
    ]);
    const presetIdSet = new Set<string>();
    const catalogSet = new Set(ids);
    for (const preset of FLAG_HUB_PRESETS) {
      expect(preset.id.length).toBeGreaterThan(0);
      expect(presetIdSet.has(preset.id)).toBe(false);
      presetIdSet.add(preset.id);
      expect(preset.summary.trim().length).toBeGreaterThan(0);
      expect(preset.flags.length).toBeGreaterThanOrEqual(4);
      for (const f of preset.flags) {
        expect(catalogSet.has(f)).toBe(true);
      }
    }
  });

  it('sanitizes interactive workbench quick-links across all 6 packages and M3-M6 render harnesses', () => {
    expect(FLAG_HUB_WORKBENCHES.length).toBeGreaterThanOrEqual(15);
    const wbIds = new Set<string>();
    const hrefs = new Set<string>();
    for (const wb of FLAG_HUB_WORKBENCHES) {
      expect(wbIds.has(wb.id)).toBe(false);
      wbIds.add(wb.id);
      expect(wb.label.trim().length).toBeGreaterThan(0);
      expect(wb.pkg.trim().length).toBeGreaterThan(0);
      expect(wb.summary.trim().length).toBeGreaterThan(0);
      expect(sanitizeWorkbenchHref(wb.href)).toBe(wb.href);
      hrefs.add(wb.href);
    }
    for (const requiredHref of [
      '/wb/',
      '/wb/render/',
      '/wb/render/hifi.html',
      '/wb/render/models.html',
      '/wb/render/fauna.html',
      '/wb/render/weather.html',
      '/wb/render/building.html',
      '/wb/render/caves-lighting.html',
      '/wb/render/system-space.html',
      '/wb/worldgen/',
      '/wb/ui/m3-m6.html',
      '/wb/ui/',
      '/wb/audio/',
      '/wb/light/',
      '/wb/noise/',
    ]) {
      expect(hrefs.has(requiredHref)).toBe(true);
    }
    expect(sanitizeWorkbenchHref('/wb/')).toBe('/wb/');
    expect(sanitizeWorkbenchHref('/wb/ui/m3-m6.html')).toBe('/wb/ui/m3-m6.html');
    expect(sanitizeWorkbenchHref('/wb/../package.json')).toBe('');
    expect(sanitizeWorkbenchHref('//evil.example/wb/')).toBe('');
    expect(sanitizeWorkbenchHref('javascript:alert(1)')).toBe('');
    expect(sanitizeWorkbenchHref('https://example.com/wb/')).toBe('');
    expect(sanitizeWorkbenchHref('/other/page.html')).toBe('');

    const normalized = normalizeFlagHubDetail({
      visible: true,
      workbenches: [
        { id: 'bad', label: 'Bad', pkg: 'evil', summary: 'x', href: 'javascript:alert(1)' },
        { id: 'custom-wb', label: 'Custom WB', pkg: 'ui', summary: 'Safe', href: '/wb/ui/' },
      ],
    });
    expect(normalized.workbenches).toEqual([
      { id: 'custom-wb', label: 'Custom WB', pkg: 'ui', summary: 'Safe', href: '/wb/ui/' },
    ]);
  });

  it('normalizes, parses, and formats URL flags safely without duplicates', () => {
    expect(normalizeFlagToken(' System-Space ')).toBe('system-space');
    expect(normalizeFlagToken('<script>alert(1)</script>')).toBe('');
    expect(
      normalizeFlagList(['flag-hub,fauna', 'ecology', 'FAUNA', 'bad token!', 'system-space']),
    ).toEqual(['flag-hub', 'fauna', 'ecology', 'system-space']);
    expect(parseFlagsQuery('?r=foo&flags=flag-hub,weather&flags=fauna,weather')).toEqual([
      'flag-hub',
      'weather',
      'fauna',
    ]);
    expect(formatFlagsQuery(['flag-hub', 'weather', 'fauna'])).toBe('flags=flag-hub,weather,fauna');
    expect(formatFlagsQuery([])).toBe('');
  });

  it('toggles individual flags and expands implied dependencies', () => {
    const added = toggleFlagInList(['flag-hub'], 'caves-lighting', {
      catalog: FLAG_HUB_CATALOG,
      keepHubFlag: true,
    });
    expect(added).toEqual(['flag-hub', 'caves-lighting', 'underground-caves']);

    const removed = toggleFlagInList(added, 'caves-lighting', {
      catalog: FLAG_HUB_CATALOG,
      keepHubFlag: true,
    });
    expect(removed).toEqual(['flag-hub', 'underground-caves']);

    const keepsHub = toggleFlagInList(['fauna'], 'fauna', { keepHubFlag: true });
    expect(keepsHub).toEqual(['flag-hub']);
  });

  it('applies presets preserving flag-hub and unknown custom URL flags and highlights exact bundles cleanly', () => {
    const preset = FLAG_HUB_PRESETS.find((p) => p.id === 'living-ring');
    expect(preset).toBeTruthy();
    if (!preset) return;
    const applied = applyPresetToFlags(['flag-hub', 'walking-skeleton', 'craft'], preset, {
      keepHubFlag: true,
      preserveUnknown: true,
    });
    expect(applied).toEqual([
      'flag-hub',
      'walking-skeleton',
      'fauna',
      'weather',
      'weather-precip',
      'terminator-weather',
      'caves-lighting',
      'underground-caves',
      'ecology',
      'micro-life',
      'ring-thermals',
      'sky-delighters',
    ]);
    expect(matchingPresetId(applied)).toBe('living-ring');

    // Showcase bundles include all live-bridged M2-M6 flags requested across presets.
    const showcase = FLAG_HUB_PRESETS.find((p) => p.id === 'tonight-showcase');
    expect(showcase).toBeDefined();
    for (const required of [
      'models',
      'craft',
      'digging',
      'underground-caves',
      'terminator-weather',
      'signal-cairns',
      'echo-stones',
      'ecology',
      'survival',
      'transit',
    ]) {
      expect(showcase?.flags).toContain(required);
    }

    // Every showcase preset resolves cleanly to its own id even when overlaps exist.
    for (const bundle of FLAG_HUB_PRESETS) {
      const next = applyPresetToFlags(['flag-hub'], bundle, { keepHubFlag: true });
      expect(matchingPresetId(next)).toBe(bundle.id);
    }
  });

  it('provides valid core bare-/ and active-flag hotkeys metadata with sanitization fallback', () => {
    const catalogIds = new Set(FLAG_HUB_CATALOG.map((e) => e.id));
    catalogIds.add(FLAG_HUB_FLAG);
    const seen = new Set<string>();
    let coreCount = 0;
    let flaggedCount = 0;

    for (const ctrl of FLAG_HUB_CONTROLS) {
      expect(seen.has(ctrl.id)).toBe(false);
      seen.add(ctrl.id);
      expect(ctrl.keys.trim().length).toBeGreaterThan(0);
      expect(ctrl.action.trim().length).toBeGreaterThan(0);
      expect(ctrl.summary.trim().length).toBeGreaterThan(0);
      if (ctrl.flag === undefined) {
        coreCount++;
      } else {
        flaggedCount++;
        expect(catalogIds.has(ctrl.flag)).toBe(true);
      }
    }
    expect(coreCount).toBeGreaterThanOrEqual(6);
    expect(flaggedCount).toBeGreaterThanOrEqual(20);

    const custom = normalizeFlagHubDetail({
      visible: true,
      controls: [
        { id: '', keys: 'X', action: 'Invalid', summary: 'skip' },
        {
          id: 'custom-bind',
          keys: ' Shift+T ',
          action: ' Custom ',
          summary: ' Test ',
          flag: 'FAUNA',
        },
      ],
    });
    expect(custom.controls).toEqual([
      { id: 'custom-bind', keys: 'Shift+T', action: 'Custom', summary: 'Test', flag: 'fauna' },
    ]);

    const fallback = normalizeFlagHubDetail({ visible: true, controls: [] });
    expect(fallback.controls).toEqual(FLAG_HUB_CONTROLS);
  });

  it('sanitizes malformed event detail payloads and web-flag-hub active/availableFlags bridge cleanly', () => {
    const detail = normalizeFlagHubDetail({
      visible: true,
      open: true,
      activeFlags: ['flag-hub', 'bad!'],
      note: ' Ready ',
    });
    expect(detail.visible).toBe(true);
    expect(detail.open).toBe(true);
    expect(detail.activeFlags).toEqual([FLAG_HUB_FLAG]);
    expect(detail.note).toBe('Ready');
    expect(detail.entries).toHaveLength(FLAG_HUB_CATALOG.length);

    const webDetail = normalizeFlagHubDetail({
      active: true,
      visible: false,
      activeFlags: ['flag-hub', 'fauna'],
      availableFlags: [
        { name: 'custom-runtime-demo', task: 'web-demo', turnsOn: 'Demo toggle', active: true },
      ],
      urlPreview: '/r/amber-reach?flags=flag-hub,fauna,custom-runtime-demo',
    });
    expect(webDetail.visible).toBe(true);
    expect(webDetail.open).toBe(false);
    expect(webDetail.activeFlags).toContain('custom-runtime-demo');
    expect(
      webDetail.entries.some((e) => e.id === 'custom-runtime-demo' && e.milestone === 'other'),
    ).toBe(true);
    expect(webDetail.urlPreview).toBe('/r/amber-reach?flags=flag-hub,fauna,custom-runtime-demo');
  });

  it('includes zero-!important reduced-motion, Clean View, #3053/#3088 HUD-yield, and complete forced-colors CSS rules', () => {
    expect(FLAG_HUB_CSS).not.toContain('!important');
    expect(FLAG_HUB_CSS).toContain(':focus-visible');
    expect(FLAG_HUB_CSS).toContain('@media (prefers-reduced-motion: no-preference)');
    expect(FLAG_HUB_CSS).toContain('@starting-style');
    expect(FLAG_HUB_CSS).toContain('@supports (content-visibility: auto)');
    expect(FLAG_HUB_CSS).toContain('contain-intrinsic-size: auto 64px;');
    expect(FLAG_HUB_CSS).toContain('scale: none;');
    expect(FLAG_HUB_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(FLAG_HUB_CSS).toContain('html.aw-clean .aw-panel.aw-p-flag-hub');
    expect(FLAG_HUB_CSS).toContain('body.aw-clean .aw-panel.aw-p-flag-hub');
    expect(FLAG_HUB_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-flag-hub');
    expect(FLAG_HUB_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-flag-hub');
    expect(FLAG_HUB_CSS).toContain('calc(100dvh - 328px)');
    const fcBlock = FLAG_HUB_CSS.slice(FLAG_HUB_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('.aw-ui button.aw-flaghub-open:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui a.aw-flaghub-wb:hover');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-flaghub-chip[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('.aw-flaghub-chip-desc');
    expect(fcBlock).toContain('color: inherit;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('guards null/array/malformed entries, blocks prototype-inherited fields, caps items/text, strips control chars & ships 5th Clean View + 100dvw clamp', () => {
    expect(sanitizeWorkbenchHref(null as unknown as string)).toBe('');
    expect(normalizeFlagToken(42 as unknown as string)).toBe('');
    expect(parseFlagsQuery(undefined as unknown as string)).toEqual([]);

    const protoDetail = Object.create({
      active: true,
      visible: true,
      open: true,
      activeFlags: ['fauna'],
      note: 'Proto Note',
      urlPreview: '/r/proto',
    });
    const cleanProto = normalizeFlagHubDetail(protoDetail);
    expect(cleanProto.visible).toBe(false);
    expect(cleanProto.open).toBeUndefined();
    expect(cleanProto.activeFlags).toEqual([]);
    expect(cleanProto.note).toBe('');
    expect(cleanProto.urlPreview).toBe('');

    expect(normalizeFlagHubDetail([]).visible).toBe(false);

    // Non-object / malformed entries, presets, and workbenches must not throw TypeError.
    const safe = normalizeFlagHubDetail({
      visible: true,
      entries: [
        null,
        [],
        { id: 'demo-flag', milestone: 'm2-craft-audio', label: 123, description: null },
        { id: 'bad-ms', milestone: '__proto__', label: 'Bad', description: 'Bad' },
      ],
      presets: [null, [], { id: 'demo-preset', label: 99, summary: undefined, flags: ['fauna'] }],
      workbenches: [
        null,
        [],
        { id: 'demo-wb', label: null, pkg: 42, summary: {}, href: '/wb/ui/' },
      ],
      note: `Ready\u0007\u001b ${'N'.repeat(MAX_FLAG_HUB_TEXT_LEN + 20)}`,
      urlPreview: '/r/amber\u0000\u009b?flags=flag-hub',
    });
    expect(safe.entries).toEqual([
      {
        id: 'demo-flag',
        label: 'demo-flag',
        milestone: 'm2-craft-audio',
        description: '',
        implies: undefined,
      },
    ]);
    expect(safe.presets).toEqual([
      { id: 'demo-preset', label: 'demo-preset', summary: '', flags: ['fauna'] },
    ]);
    expect(safe.workbenches).toEqual([
      { id: 'demo-wb', label: 'demo-wb', pkg: 'pkg', summary: '', href: '/wb/ui/' },
    ]);
    expect(safe.note.length).toBe(MAX_FLAG_HUB_TEXT_LEN);
    expect(safe.note).not.toContain('\u0007');
    expect(safe.urlPreview).toBe('/r/amber?flags=flag-hub');

    const overFlags = Array.from({ length: MAX_FLAG_HUB_ITEMS + 15 }, (_, i) => `flag-${i}`);
    expect(normalizeFlagList(overFlags)).toHaveLength(MAX_FLAG_HUB_ITEMS);

    expect(FLAG_HUB_CSS).toContain('.aw-clean .aw-panel.aw-p-flag-hub');
    expect(FLAG_HUB_CSS).toContain('.aw-clean dialog.aw-flaghub-dialog');
    expect(FLAG_HUB_CSS).toContain('width: min(46rem, calc(100dvw - 2rem));');

    expect(normalizeFlagHubDetail({ visible: true, showTrigger: false }).showTrigger).toBe(false);
    expect(
      normalizeFlagHubDetail({ visible: true, showTrigger: 'nope' }).showTrigger,
    ).toBeUndefined();
  });
});
