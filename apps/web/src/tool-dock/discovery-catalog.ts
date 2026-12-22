// Pure Discovery & Goals catalog entries, `?flags=` URL builder, and ring-eligibility rules (`#5375`, #5977).
import type { RingSpec } from '@arcward/core';
import { estimateLapTimes } from '@arcward/sim';
import type { ToolDockCategory } from '@arcward/ui';

export interface ToolDockCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category: ToolDockCategory;
  readonly shortcut?: string;
  readonly flag?: string;
  readonly openEvent?: string;
  readonly alwaysActive?: boolean;
  readonly selector?: string;
  readonly dialogSelector?: string;
  readonly preferTriggerKey?: boolean;
  readonly triggerKey?: {
    readonly code: string;
    readonly key: string;
    readonly shiftKey?: boolean;
  };
}

const MAX_TOOL_DOCK_FLAG_CHARS = 64;

export const DISCOVERY_TOOL_CATALOG_ENTRIES: readonly ToolDockCatalogEntry[] = [
  {
    id: 'exploration-history',
    label: 'Exploration History',
    description: 'Revisit past rings, discoveries and saved views.',
    category: 'explore',
    alwaysActive: true,
    openEvent: 'arcward:open-exploration-history',
    selector: '.aw-eh-trigger',
  },
  {
    id: 'shared-directory',
    label: 'Shared Worlds',
    description: 'Find other explorers in the shared world directory.',
    category: 'explore',
    shortcut: 'Alt+Shift+7',
    flag: 'shared-directory',
    selector: '.aw-sd-pill',
  },
  {
    id: 'vista-hunts',
    label: 'Today’s Vista Hunt',
    description: 'Frame today’s daily vista clue and stamp a celebratory postcard.',
    category: 'explore',
    flag: 'vista-hunts',
    openEvent: 'arcward:open-vista-hunts',
    selector: '.aw-vista-hunt',
  },
  {
    id: 'first-lap',
    label: 'First Lap of the Ring',
    description: 'Drop a lap cairn, circumnavigate a cylinder or small ring & record the lap.',
    category: 'explore',
    flag: 'first-lap',
    openEvent: 'arcward:open-first-lap',
    selector: '.aw-fl-host',
  },
  {
    id: 'ring-pulse',
    label: 'Ring of Light',
    description: 'Send light both ways round the ring and watch it climb the arch and come home.',
    category: 'explore',
    shortcut: 'Shift+O',
    flag: 'ring-pulse',
    openEvent: 'arcward:open-ring-pulse',
  },
  {
    id: 'waypoints',
    label: 'Landmarks & Waypoints',
    description: 'Curated ring landmarks, personal pins (Shift+M) & adaptive ETA.',
    category: 'explore',
    shortcut: 'Alt+Shift+,',
    flag: 'waypoints',
    selector: '.aw-wp-actions button[aria-expanded]',
  },
  {
    id: 'arch-telescope',
    label: 'Arch Telescope',
    description: 'Raise a 4x–200x telescope (.) to inspect distant places & pin waypoints.',
    category: 'explore',
    shortcut: '.',
    flag: 'arch-telescope',
    selector: '.aw-arch-telescope button',
    triggerKey: { code: 'Period', key: '.' },
  },
];

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Checks `no-<flag>` / `-<flag>` opt-out tokens on an address or resolved flag list. */
export function isFlagOptedOut(flags: readonly string[] | undefined, flag: string): boolean {
  return Array.isArray(flags) && (flags.includes(`no-${flag}`) || flags.includes(`-${flag}`));
}

/** Pure helper: appends `flag` into a URL's `?flags=` query parameter without duplicates. */
export function buildFlagEnableUrl(href: string, flag: string): string {
  const safeHref = typeof href === 'string' && !hasControlChars(href) ? href : '/';
  const trimmed =
    typeof flag === 'string' &&
    !hasControlChars(flag) &&
    flag.trim().length <= MAX_TOOL_DOCK_FLAG_CHARS
      ? flag.trim()
      : '';
  if (!trimmed) return safeHref.startsWith('/') && !safeHref.startsWith('//') ? safeHref : '/';
  try {
    const url = new URL(safeHref, 'https://arcward.app');
    const safePath =
      url.pathname.startsWith('/') &&
      !url.pathname.startsWith('//') &&
      !url.pathname.startsWith('/\\')
        ? url.pathname
        : '/';
    const current = url.searchParams
      .getAll('flags')
      .flatMap((v) => v.split(','))
      .map((t) => t.trim())
      .filter((t) => t && t !== `no-${trimmed}` && t !== `-${trimmed}`);
    if (!current.includes(trimmed)) current.push(trimmed);
    url.searchParams.delete('flags');
    url.searchParams.set('flags', current.join(','));
    const safeHash = !hasControlChars(url.hash) ? url.hash : '';
    return `${safePath}${url.search}${safeHash}`;
  } catch {
    return '/';
  }
}

/**
 * Matches `first-lap/model.ts`: a ring can only start a First Lap when it has a positive
 * finite circumference whose fastest craft estimate fits inside `LAP_FEW_SITTINGS_S`.
 */
export function isFirstLapEligible(
  spec: Pick<RingSpec, 'circumferenceM' | 'spinMps'> | undefined,
): boolean {
  const circumferenceM = spec?.circumferenceM;
  if (
    typeof circumferenceM !== 'number' ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return false;
  }
  const spinMps =
    typeof spec?.spinMps === 'number' && Number.isFinite(spec.spinMps) ? spec.spinMps : 0;
  return estimateLapTimes(circumferenceM, spinMps).offer !== null;
}

export interface NextDiscoveryGoalsInput {
  readonly spec: Pick<RingSpec, 'circumferenceM' | 'spinMps'> | undefined;
  readonly hasActiveFlag: (flag: string) => boolean;
  readonly canLaunchWaypoints?: boolean;
}

/**
 * Resolves achievable post-First-Light goal labels for the active ring, omitting `First Lap`
 * when a ring is too large (e.g. `great`) and falling back cleanly when `Vista Hunt` is off.
 */
export function resolveNextDiscoveryGoals(input: NextDiscoveryGoalsInput): readonly string[] {
  const goals: string[] = [];
  if (input.hasActiveFlag('vista-hunts')) goals.push('Vista Hunt');
  if (input.hasActiveFlag('first-lap') && isFirstLapEligible(input.spec)) {
    goals.push('First Lap');
  }
  if (goals.length > 0) return goals;

  if (input.hasActiveFlag('waypoints')) goals.push('Waypoints');
  else if (input.hasActiveFlag('lore-decoder')) goals.push('Lore Decoder');
  else if (input.hasActiveFlag('arch-telescope')) goals.push('Arch Telescope');
  else if (input.canLaunchWaypoints) goals.push('Waypoints');
  return goals;
}
