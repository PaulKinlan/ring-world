// Shared event protocol, catalog types, and pure filtering helpers for the Command & Tool Dock
// panel (`?flags=ui-tool-dock`). Zero DOM or worker dependencies.

export const TOOL_DOCK_PANEL_ID = 'tool-dock';
export const TOOL_DOCK_STYLE_ID = 'aw-tool-dock-style';
export const TOOL_DOCK_FLAG = 'ui-tool-dock';
export const TOOL_DOCK_EVENT = 'arcward:tool-dock';
export const TOOL_DOCK_ACTION_EVENT = 'arcward:tool-dock-action';
export const TOOL_DOCK_READY_EVENT = 'arcward:tool-dock-ready';
export const MAX_TOOL_DOCK_ITEMS = 256;

export type ToolDockCategory = 'explore' | 'build' | 'craft' | 'settings';

export const TOOL_DOCK_CATEGORIES: readonly {
  readonly id: ToolDockCategory;
  readonly label: string;
}[] = [
  { id: 'explore', label: 'Explore' },
  { id: 'build', label: 'Build & Mark' },
  { id: 'craft', label: 'Craft & Photo' },
  { id: 'settings', label: 'Modes & Settings' },
];

const VALID_CATEGORIES: ReadonlySet<string> = new Set(TOOL_DOCK_CATEGORIES.map((c) => c.id));

export interface ToolDockItem {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category: ToolDockCategory;
  readonly shortcut?: string;
  readonly flag?: string;
  readonly active: boolean;
  readonly badge?: string;
}

export interface ToolDockDetail {
  readonly active: boolean;
  readonly open?: boolean;
  readonly items: readonly ToolDockItem[];
}

export interface ToolDockActionDetail {
  readonly id: string;
  readonly flag?: string;
  readonly active: boolean;
}

function stripControlChars(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += s[i];
  }
  return out;
}

function sliceSafe(s: string, max: number): string {
  if (s.length <= max) return s;
  const end =
    max > 0 && s.charCodeAt(max - 1) >= 0xd800 && s.charCodeAt(max - 1) <= 0xdbff ? max - 1 : max;
  return s.slice(0, end);
}

function cleanString(v: unknown, maxLen: number): string {
  if (typeof v !== 'string') return '';
  return sliceSafe(stripControlChars(v).trim(), maxLen);
}

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Validates and normalizes an incoming `TOOL_DOCK_EVENT` payload safely. */
export function normalizeToolDockDetail(raw: unknown): ToolDockDetail {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { active: false, items: [] };
  const obj = raw as Record<string, unknown>;
  const active = ownProp(obj, 'active') === true;
  const rawOpen = ownProp(obj, 'open');
  const open = typeof rawOpen === 'boolean' ? rawOpen : undefined;
  const maybeItems = ownProp(obj, 'items');
  const rawItems = Array.isArray(maybeItems) ? maybeItems : [];
  const items: ToolDockItem[] = [];
  const seen = new Set<string>();
  for (const entry of rawItems) {
    if (items.length >= MAX_TOOL_DOCK_ITEMS) break;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const e = entry as Record<string, unknown>;
    const id = cleanString(ownProp(e, 'id'), 64);
    const label = cleanString(ownProp(e, 'label'), 80);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    const cat = cleanString(ownProp(e, 'category'), 32).toLowerCase();
    const category: ToolDockCategory = VALID_CATEGORIES.has(cat)
      ? (cat as ToolDockCategory)
      : 'explore';
    const description = cleanString(ownProp(e, 'description'), 160);
    const shortcut = cleanString(ownProp(e, 'shortcut'), 16) || undefined;
    const flag = cleanString(ownProp(e, 'flag'), 64) || undefined;
    const badge = cleanString(ownProp(e, 'badge'), 24) || undefined;
    items.push({
      id,
      label,
      description,
      category,
      ...(shortcut ? { shortcut } : {}),
      ...(flag ? { flag } : {}),
      active: ownProp(e, 'active') === true,
      ...(badge ? { badge } : {}),
    });
  }
  return { active, ...(open !== undefined ? { open } : {}), items };
}

/** Case-insensitive substring filter over tool labels, descriptions, shortcuts, and flag names. */
export function filterToolDockItems(
  items: readonly ToolDockItem[],
  query: string,
): readonly ToolDockItem[] {
  if (!Array.isArray(items)) return [];
  const q = typeof query === 'string' ? stripControlChars(query).trim().toLowerCase() : '';
  if (!q) return items;
  return items.filter((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const obj = item as unknown as Record<string, unknown>;
    const label = ownProp(obj, 'label');
    const description = ownProp(obj, 'description');
    const id = ownProp(obj, 'id');
    const flag = ownProp(obj, 'flag');
    const shortcut = ownProp(obj, 'shortcut');
    return (
      (typeof label === 'string' && label.toLowerCase().includes(q)) ||
      (typeof description === 'string' && description.toLowerCase().includes(q)) ||
      (typeof id === 'string' && id.toLowerCase().includes(q)) ||
      (typeof flag === 'string' && flag.toLowerCase().includes(q)) ||
      (typeof shortcut === 'string' && shortcut.toLowerCase().includes(q))
    );
  });
}
