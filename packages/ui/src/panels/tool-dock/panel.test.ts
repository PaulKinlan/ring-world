import { describe, expect, it } from 'vitest';
import { TOOL_DOCK_CSS } from './panel.ts';
import { filterToolDockItems, normalizeToolDockDetail, type ToolDockItem } from './types.ts';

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
    expect(TOOL_DOCK_CSS).toContain('calc(100dvh - 328px)');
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
});
