import { describe, expect, it } from 'vitest';
import {
  applyPresetToFlags,
  FLAG_HUB_CATALOG,
  FLAG_HUB_FLAG,
  FLAG_HUB_MILESTONES,
  FLAG_HUB_PRESETS,
  FLAG_HUB_WORKBENCHES,
  formatFlagsQuery,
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
    for (const required of [
      'gear',
      'audio-stings',
      'audio-ambience',
      'caves-lighting',
      'underground-caves',
      'signal-cairns',
      'echo-stones',
      'world-markings',
      'weather-precip',
      'terminator-weather',
      'overview-plants',
      'shader-debug',
      'system-space',
      'a11y-settings',
      'ui-survey-callouts',
      'mobile-shell',
    ]) {
      expect(ids).toContain(required);
    }
    expect(FLAG_HUB_PRESETS.map((p) => p.label)).toEqual([
      'Living Ring',
      'Chord Flight',
      'Survival + Building',
      'Full Field Showcase',
      'System Space',
    ]);
  });

  it('sanitizes interactive workbench quick-links safely', () => {
    expect(FLAG_HUB_WORKBENCHES.length).toBeGreaterThanOrEqual(8);
    for (const wb of FLAG_HUB_WORKBENCHES) {
      expect(sanitizeWorkbenchHref(wb.href)).toBe(wb.href);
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

  it('applies presets preserving flag-hub and unknown custom URL flags', () => {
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
      'ecology',
      'fauna',
      'micro-life',
      'weather',
      'sky-delighters',
    ]);
    expect(matchingPresetId(applied)).toBe('living-ring');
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
});
