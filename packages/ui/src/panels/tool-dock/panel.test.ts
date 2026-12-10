import { describe, expect, it } from 'vitest';
import { TOOL_DOCK_CSS } from './panel.ts';
import {
  filterToolDockItems,
  MAX_TOOL_DOCK_ITEMS,
  normalizeToolDockDetail,
  type ToolDockItem,
} from './types.ts';

describe('tool-dock pure helpers & a11y CSS', () => {
  it('normalizes incoming detail safely and deduplicates malformed entries', () => {
    expect(normalizeToolDockDetail(null)).toEqual({ active: false, items: [] });
    const norm = normalizeToolDockDetail({
      active: true,
      open: true,
      items: [
        {
          id: 'photo-mode',
          label: 'Photo Mode',
          description: 'Freeze sun & capture screenshots',
          category: 'craft',
          shortcut: 'P',
          flag: 'photo-mode',
          active: true,
        },
        { id: 'photo-mode', label: 'Duplicate', description: 'Ignored', category: 'craft' },
        { id: '', label: 'Missing id' },
        { id: 'unknown-cat', label: 'Other', description: 'Fallback cat', category: 'bogus' },
      ],
    });
    expect(norm.active).toBe(true);
    expect(norm.open).toBe(true);
    expect(norm.items).toHaveLength(2);
    expect(norm.items[0]).toMatchObject({ id: 'photo-mode', active: true, shortcut: 'P' });
    expect(norm.items[1]).toMatchObject({ id: 'unknown-cat', category: 'explore', active: false });
  });

  it('filters tool items across label, description, id, flag, and shortcut', () => {
    const items: ToolDockItem[] = [
      {
        id: 'photo-mode',
        label: 'Photo Mode',
        description: 'Capture clean screenshots',
        category: 'craft',
        shortcut: 'P',
        flag: 'photo-mode',
        active: true,
      },
      {
        id: 'cairns',
        label: 'Signal Cairns',
        description: 'Stacked stone trail markers',
        category: 'build',
        flag: 'cairns',
        active: false,
      },
    ];
    expect(filterToolDockItems(items, '')).toHaveLength(2);
    expect(filterToolDockItems(items, 'stone').map((i) => i.id)).toEqual(['cairns']);
    expect(filterToolDockItems(items, 'PHOTO').map((i) => i.id)).toEqual(['photo-mode']);
    expect(filterToolDockItems(items, 'missing')).toHaveLength(0);
  });

  it('includes zero-!important focus-visible, prefers-reduced-motion, Clean View, HUD-yield, and complete forced-colors CSS rules', () => {
    expect(TOOL_DOCK_CSS).not.toContain('!important');
    expect(TOOL_DOCK_CSS).toContain(':focus-visible');
    expect(TOOL_DOCK_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(TOOL_DOCK_CSS).toContain('html.aw-clean .aw-panel.aw-p-tool-dock');
    expect(TOOL_DOCK_CSS).toContain('body.aw-clean .aw-panel.aw-p-tool-dock');
    expect(TOOL_DOCK_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-tool-dock');
    expect(TOOL_DOCK_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-tool-dock');
    expect(TOOL_DOCK_CSS).toContain('.aw-clean .aw-panel.aw-p-tool-dock');
    expect(TOOL_DOCK_CSS).toContain('.aw-clean dialog.aw-tooldock-dialog');
    expect(TOOL_DOCK_CSS).toContain('calc(100dvw - 2rem)');
    expect(TOOL_DOCK_CSS).toContain('max-height: calc(100dvh - 36px);');
    expect(TOOL_DOCK_CSS).not.toContain('calc(100dvh - 196px)');
    expect(TOOL_DOCK_CSS).not.toContain('calc(100dvh - 328px)');
    expect(TOOL_DOCK_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = TOOL_DOCK_CSS.slice(TOOL_DOCK_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('.aw-ui button.aw-tooldock-open:hover:not(:disabled)');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-tooldock-item[data-selected="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('.aw-tooldock-search::placeholder');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('rejects arrays, prototype-inherited fields, control characters, and oversized item payloads', () => {
    expect(normalizeToolDockDetail([])).toEqual({ active: false, items: [] });

    const protoDetail = Object.create({
      active: true,
      open: true,
      items: [{ id: 'leaked', label: 'Leaked' }],
    });
    expect(normalizeToolDockDetail(protoDetail)).toEqual({ active: false, items: [] });

    const protoItem = Object.create({
      id: 'proto-id',
      label: 'Proto Label',
      description: 'Inherited',
      active: true,
      flag: 'proto-flag',
    });
    const norm = normalizeToolDockDetail({
      active: true,
      items: [
        [],
        protoItem,
        {
          id: 'sky\u0000\u001b[31m-dock',
          label: 'Sky\u0007 Dock\u007f',
          description: 'Clean\u000b desc\u009b',
          category: '  CRAFT ',
          shortcut: '\u0001P',
          flag: 'sky\u0000-flag',
          badge: 'Live\u0008',
          active: true,
        },
      ],
    });
    expect(norm.items).toHaveLength(1);
    expect(norm.items[0]).toEqual({
      id: 'sky[31m-dock',
      label: 'Sky Dock',
      description: 'Clean desc',
      category: 'craft',
      shortcut: 'P',
      flag: 'sky-flag',
      badge: 'Live',
      active: true,
    });

    const huge = Array.from({ length: MAX_TOOL_DOCK_ITEMS + 50 }, (_, i) => ({
      id: `tool-${i}`,
      label: `Tool ${i}`,
    }));
    const capped = normalizeToolDockDetail({ active: true, items: huge });
    expect(capped.items).toHaveLength(MAX_TOOL_DOCK_ITEMS);

    expect(filterToolDockItems(null as unknown as ToolDockItem[], 'sky')).toEqual([]);
    expect(filterToolDockItems(norm.items, undefined as unknown as string)).toEqual(norm.items);
    expect(filterToolDockItems(norm.items, '\u0007sky')).toEqual(norm.items);

    // Filter ignores array & prototype-inherited tool items, and label truncation stays surrogate-safe.
    const inheritedFilterItem = Object.create({
      id: 'proto',
      label: 'Sky Proto',
      description: 'Leaked',
    }) as ToolDockItem;
    expect(
      filterToolDockItems([inheritedFilterItem, [] as unknown as ToolDockItem], 'sky'),
    ).toEqual([]);
    const emojiNorm = normalizeToolDockDetail({
      active: true,
      items: [{ id: 'emoji', label: `${'a'.repeat(79)}🪐tail`, description: 'ok' }],
    });
    expect(emojiNorm.items[0]?.label.length).toBe(79);
  });
});
