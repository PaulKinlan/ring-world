// Bare-`/` `?` Help & Controls Guide modal metadata & guards (`packages/ui/src/panels/help/types.ts`).
// Pure helpers — zero DOM side effects, zero `@arcward/sim`/`@arcward/render` imports.
import type { UiBuildInfo } from '../../types.ts';

export {
  HELP_OPEN_EVENT,
  HELP_PANEL_ID,
  HELP_STYLE_ID,
  isHelpCleanViewActive,
  NO_ACTIVE_DOC,
  shouldCloseHelpOnEscape,
  shouldHandleHelpHotkey,
} from './guards.ts';

const GITHUB_COMMIT_PREFIX = 'https://github.com/PaulKinlan/ring-world/commit/';
const GITHUB_COMMIT_PATH_RE = /^\/PaulKinlan\/ring-world\/commit\/[0-9a-f]{7,40}$/i;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const MAX_HELP_SHORT_COMMIT_LEN = 12;
const MAX_HELP_BUILT_AT_LEN = 64;

function stripHelpControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out;
}

function ownRecordProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sanitizeShortText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return stripHelpControlChars(raw).trim().slice(0, maxLen);
}

export interface HelpControlItem {
  readonly keys: readonly string[];
  readonly label: string;
  readonly detail: string;
}

export interface HelpControlSection {
  readonly id: string;
  readonly title: string;
  readonly items: readonly HelpControlItem[];
}

export interface HelpBuildMetadata {
  readonly commit: string;
  readonly shortCommit: string;
  readonly commitUrl: string;
  readonly healthUrl: string;
  readonly builtAt: string;
}

/** Scannable 6-section Help & Controls reference surfaced directly on bare `/`. */
export const HELP_CONTROL_SECTIONS: readonly HelpControlSection[] = Object.freeze([
  {
    id: 'movement',
    title: 'Walk, Run & Jump',
    items: [
      {
        keys: ['W', 'A', 'S', 'D'],
        label: 'Move',
        detail: 'Arrow keys also move; drag or click canvas to look',
      },
      {
        keys: ['Shift'],
        label: 'Sprint / Run',
        detail: 'Hold while walking for a faster stride (touch Sprint on phone)',
      },
      {
        keys: ['Space'],
        label: 'Jump',
        detail: 'Crisp variable-height jump with coyote time & input buffer',
      },
      {
        keys: ['Shift+Space', 'Space'],
        label: 'Ring Glider (Walk)',
        detail:
          'Sprint-jump then tap Space aloft (or hold Space at Suit apex) to glide; Space flares, C dives',
      },
    ],
  },
  {
    id: 'flight',
    title: 'Fly & Autopilot',
    items: [
      { keys: ['F'], label: 'Walk / Fly', detail: 'Switch between ground walking and free flight' },
      {
        keys: ['Wheel', '[', ']', '-', '='],
        label: 'Fly Speed',
        detail:
          'Hold ] or = for faster, [ or - for slower. Four taps change speed tenfold. Hold Shift for a temporary 10× boost.',
      },
      {
        keys: ['Space', 'C'],
        label: 'Ascend / Descend',
        detail: 'Climb or dive vertically while flying',
      },
      {
        keys: ['Page Up', 'Page Down', 'Home'],
        label: 'Long-distance flight',
        detail: 'In Fly, step up or down by 10×. Home sets 10 m/s. On Mac use Fn with ↑, ↓ or ←.',
      },
      {
        keys: ['Alt', 'Option'],
        label: 'Shortcut hints',
        detail: 'Hold to see common keys and release the pointer. Release before using a shortcut.',
      },
      {
        keys: ['Autopilot'],
        label: 'Autopilot Modes',
        detail: 'Open Cruise, Tour, Terrain-Follow & Orbital Climb in the Fly bar',
      },
    ],
  },
  {
    id: 'craft',
    title: 'Flying Craft',
    items: [
      {
        keys: ['Choose vehicle'],
        label: 'Mount or dismount',
        detail: 'Choose Foot to dismount. F toggles free flight, not a vehicle.',
      },
      {
        keys: ['G'],
        label: 'Craft Tiers',
        detail:
          'Cycle Foot, Suit, Flycycle and Ship when available. In Suit, hold Space at Suit apex to glide',
      },
    ],
  },
  {
    id: 'tools',
    title: 'Dig, Draw & Build',
    items: [
      {
        keys: ['Dig'],
        label: 'Excavate Terrain',
        detail: 'Open Dig in the top-right dock to carve caves & strata',
      },
      {
        keys: ['Draw', 'X'],
        label: 'World Markings',
        detail: 'Open the Stamp & Stencil Kit to paint mineral rock motifs',
      },
      {
        keys: ['Build'],
        label: 'Modular Shelters',
        detail: 'Snap walls, roofs, hearths & beacons on solid land strips',
      },
    ],
  },
  {
    id: 'sharing',
    title: 'Share & Live Location',
    items: [
      {
        keys: ['K', 'Tab', 'Enter'],
        label: 'Screenshot & Share',
        detail: 'Capture a PNG screenshot and share natively or copy link',
      },
      {
        keys: ['Live /w/'],
        label: 'Share Live Location',
        detail: 'Create a /w/ join link so friends spawn right beside you',
      },
      {
        keys: ['B'],
        label: 'Saved Vistas',
        detail: 'Bookmark favorite viewpoints and jump back across rings',
      },
    ],
  },
  {
    id: 'shortcuts',
    title: 'Shortcuts & View',
    items: [
      {
        keys: ['?'],
        label: 'Help & Controls',
        detail: 'Search active controls when enabled; Esc to close',
      },
      {
        keys: ['M', 'R'],
        label: 'World Picker',
        detail: 'Switch rings, O’Neill habitats & world presets',
      },
      {
        keys: ['Shift+T'],
        label: 'Time of Day',
        detail: 'Scrub sunlight, dawn, dusk & shadow-square eclipses',
      },
      { keys: ['H'], label: 'Clean View', detail: 'Hide all HUD overlays for clean screenshots' },
      { keys: ['`'], label: 'Perf HUD', detail: 'Toggle live frame-time & draw telemetry' },
      { keys: ['Esc'], label: 'Close Dialog', detail: 'Dismiss the topmost open dialog' },
    ],
  },
]);

function normalizeSha(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/-dirty$/i, '');
  return COMMIT_SHA_RE.test(cleaned) ? cleaned.toLowerCase() : '';
}

function sanitizeCommitUrl(raw: unknown, sha: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && stripHelpControlChars(trimmed) === trimmed) {
      try {
        const parsed = new URL(trimmed);
        if (
          parsed.protocol === 'https:' &&
          parsed.hostname === 'github.com' &&
          parsed.username === '' &&
          parsed.password === '' &&
          parsed.port === '' &&
          parsed.search === '' &&
          parsed.hash === '' &&
          GITHUB_COMMIT_PATH_RE.test(parsed.pathname)
        ) {
          return parsed.href;
        }
      } catch {
        // Fall through to canonical commit URL.
      }
    }
  }
  return sha ? `${GITHUB_COMMIT_PREFIX}${sha}` : '';
}

function sanitizeHealthUrl(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (
      trimmed.startsWith('/') &&
      !trimmed.startsWith('//') &&
      !trimmed.includes('\\') &&
      !/\s/.test(trimmed) &&
      stripHelpControlChars(trimmed) === trimmed
    ) {
      return trimmed;
    }
  }
  return '/health';
}

/**
 * Resolves hosted build commit metadata from explicit `UiApi.buildInfo` props first,
 * falling back to `document.documentElement.dataset` published by `apps/web/src/main.ts`.
 */
export function resolveHelpBuildMetadata(
  apiBuildInfo: UiBuildInfo | null | undefined,
  doc: Document | null | undefined,
): HelpBuildMetadata {
  const apiRec =
    apiBuildInfo && typeof apiBuildInfo === 'object' && !Array.isArray(apiBuildInfo)
      ? (apiBuildInfo as unknown as Record<string, unknown>)
      : null;
  const ds = doc?.documentElement?.dataset;
  const commit =
    normalizeSha(apiRec ? ownRecordProp(apiRec, 'commit') : undefined) ||
    normalizeSha(ds?.awBuildCommit);
  const rawShort =
    sanitizeShortText(
      apiRec ? ownRecordProp(apiRec, 'shortCommit') : undefined,
      MAX_HELP_SHORT_COMMIT_LEN,
    ) || sanitizeShortText(ds?.awBuildShort, MAX_HELP_SHORT_COMMIT_LEN);
  const shortCommit = commit ? commit.slice(0, 7) : rawShort || 'dev';
  const commitUrl = sanitizeCommitUrl(
    (apiRec ? ownRecordProp(apiRec, 'commitUrl') : undefined) ?? ds?.awBuildCommitUrl,
    commit,
  );
  const healthUrl = sanitizeHealthUrl(
    (apiRec ? ownRecordProp(apiRec, 'healthUrl') : undefined) ?? ds?.awBuildHealthUrl,
  );
  const builtAt =
    sanitizeShortText(
      apiRec ? ownRecordProp(apiRec, 'builtAt') : undefined,
      MAX_HELP_BUILT_AT_LEN,
    ) || sanitizeShortText(ds?.awBuildTime, MAX_HELP_BUILT_AT_LEN);
  return { commit, shortCommit, commitUrl, healthUrl, builtAt };
}

/** Parses an optional `/health` JSON response safely into commit metadata when build-time SHA is absent. */
export function parseHealthBuildResponse(raw: unknown): Partial<HelpBuildMetadata> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const commit = normalizeSha(ownRecordProp(obj, 'commit') ?? ownRecordProp(obj, 'sha'));
  if (!commit) return null;
  const rawShort = sanitizeShortText(ownRecordProp(obj, 'shortCommit'), MAX_HELP_SHORT_COMMIT_LEN);
  const shortCommit = rawShort || commit.slice(0, 7);
  const commitUrl = sanitizeCommitUrl(ownRecordProp(obj, 'commitUrl'), commit);
  const builtAt = sanitizeShortText(ownRecordProp(obj, 'builtAt'), MAX_HELP_BUILT_AT_LEN);
  return { commit, shortCommit, commitUrl, builtAt };
}
