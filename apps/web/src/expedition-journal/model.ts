// Pure wrap-safe odometer math, deterministic journey milestones, per-ring localStorage sync,
// Markdown travelogue formatting, and collision-free `Alt+Shift+1` hotkey guards (#3540).
import { deltaPosS, floorMod, type RingPos, type RingSpec } from '@arcward/core';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { tAt } from '../world.ts';

export const EXPEDITION_JOURNAL_FLAG = 'expedition-journal';
export const EXPEDITION_JOURNAL_HOTKEY = 'Alt+Shift+1';
export const EXPEDITION_JOURNAL_EVENT = 'arcward:expedition-journal';
export const EXPEDITION_JOURNAL_STORAGE_KEY = 'arcward.journal.v1';

/** Any single-tick displacement exceeding 500 m is treated as a teleport and ignored. */
export const MAX_TELEPORT_STEP_M = 500;
const MAX_TICK_DT_S = 5;

export type ExpeditionMilestoneId =
  | 'first-steps'
  | 'took-flight'
  | 'one-km-foot'
  | 'ten-km-airborne'
  | 'high-altitude'
  | 'coastal-shore'
  | 'oneill-microgravity'
  | 'twilight-horizon';

export interface ExpeditionMilestoneDef {
  readonly id: ExpeditionMilestoneId;
  readonly label: string;
  readonly description: string;
}

export const EXPEDITION_MILESTONES: readonly ExpeditionMilestoneDef[] = [
  {
    id: 'first-steps',
    label: 'First Steps',
    description: 'Walk at least 10 m across the world floor.',
  },
  {
    id: 'took-flight',
    label: 'Took Flight',
    description: 'Lift off into sustained aerial flight.',
  },
  {
    id: 'one-km-foot',
    label: '1 km on Foot',
    description: 'Explore 1,000 m on foot in a single ring.',
  },
  {
    id: 'ten-km-airborne',
    label: '10 km Airborne',
    description: 'Fly 10 km across valleys, seas, or cylinder skies.',
  },
  {
    id: 'high-altitude',
    label: 'High Altitude > 2 km',
    description: 'Climb above 2,000 m altitude.',
  },
  {
    id: 'coastal-shore',
    label: 'Coastal Shore',
    description: 'Reach sea-level shoreline elevation (|h| <= 8 m).',
  },
  {
    id: 'oneill-microgravity',
    label: "O'Neill Microgravity < 0.5 g",
    description: 'Ascend toward an O’Neill cylinder axis below 0.50 g.',
  },
  {
    id: 'twilight-horizon',
    label: 'Twilight Horizon',
    description: 'Witness dawn or dusk along the solar terminator.',
  },
];

export interface ExpeditionRecord {
  readonly walkDistanceM: number;
  readonly flightDistanceM: number;
  readonly peakAltitudeM: number;
  readonly peakSpeedMps: number;
  readonly timeExploringS: number;
  /** Minimum effective gravity experienced on a closed O'Neill cylinder (`null` on open rings). */
  readonly minGravityG: number | null;
  /** Map of unlocked milestone ID -> unlock epoch ms. */
  readonly milestones: Partial<Record<ExpeditionMilestoneId, number>>;
}

export interface ExpeditionStorePayload {
  readonly v: 1;
  readonly rings: Record<string, ExpeditionRecord>;
}

export interface ExpeditionSampleInput {
  readonly spec: RingSpec;
  readonly prevPos: RingPos | null;
  readonly pos: RingPos;
  readonly mode: string;
  readonly dtS: number;
  readonly timeS: number;
  readonly nowMs: number;
}

export function createEmptyExpeditionRecord(): ExpeditionRecord {
  return {
    walkDistanceM: 0,
    flightDistanceM: 0,
    peakAltitudeM: 0,
    peakSpeedMps: 0,
    timeExploringS: 0,
    minGravityG: null,
    milestones: {},
  };
}

/** Stable per-ring persistence key derived from ring seed and canonical name. */
export function ringJournalKey(spec: Pick<RingSpec, 'name' | 'seed'> | null | undefined): string {
  if (!spec) return 'ring:default';
  const name =
    typeof spec.name === 'string' && spec.name.trim() ? spec.name.trim().toLowerCase() : 'ring';
  const seed =
    typeof spec.seed === 'bigint'
      ? spec.seed.toString(16)
      : typeof spec.seed === 'number' && Number.isFinite(spec.seed)
        ? String(Math.trunc(spec.seed))
        : '0';
  return `${name}:${seed}`;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

/** Effective centrifugal gravity in Earth-g inside a closed O'Neill cylinder (`null` on open rings). */
export function computeCylinderGravityG(spec: RingSpec, altitudeM: number): number | null {
  if (spec.ends !== 'caps') return null;
  const g0 = Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1;
  const radiusM =
    Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : Math.max(1, spec.circumferenceM / (2 * Math.PI));
  const h = Number.isFinite(altitudeM) ? altitudeM : 0;
  return g0 * clamp(1 - h / radiusM, 0, 1);
}

/** True when local day fraction lies in dawn (`[0.21, 0.28]`) or dusk (`[0.72, 0.79]`) twilight. */
export function isTwilightDayFraction(dayFraction: number): boolean {
  const f = floorMod(Number.isFinite(dayFraction) ? dayFraction : 0.5, 1);
  return (f >= 0.21 && f <= 0.28) || (f >= 0.72 && f <= 0.79);
}

/**
 * Advances the session odometer with a wrap-safe `deltaPosS` displacement check (`<= 500 m`
 * teleport guard) and unlocks any newly reached deterministic Journey Logbook Milestones.
 */
export function stepExpeditionRecord(
  prev: ExpeditionRecord,
  input: ExpeditionSampleInput,
): { readonly next: ExpeditionRecord; readonly newlyUnlocked: readonly ExpeditionMilestoneId[] } {
  const { spec, prevPos, pos, mode, timeS, nowMs } = input;
  const safeDt =
    Number.isFinite(input.dtS) && input.dtS > 0 ? Math.min(MAX_TICK_DT_S, input.dtS) : 0;
  const circ =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const altM = Number.isFinite(pos.h) ? pos.h : 0;
  const isWalk = mode === 'walk';

  let stepM = 0;
  let teleported = false;
  if (prevPos) {
    const ds = deltaPosS(prevPos, pos, circ);
    const du = (Number.isFinite(pos.u) ? pos.u : 0) - (Number.isFinite(prevPos.u) ? prevPos.u : 0);
    const dh = altM - (Number.isFinite(prevPos.h) ? prevPos.h : 0);
    const dist = Math.hypot(ds, du, dh);
    if (Number.isFinite(dist) && dist > MAX_TELEPORT_STEP_M) {
      teleported = true;
    } else if (Number.isFinite(dist) && dist >= 0) {
      stepM = dist;
    }
  }

  const walkDistanceM = prev.walkDistanceM + (isWalk && !teleported ? stepM : 0);
  const flightDistanceM = prev.flightDistanceM + (!isWalk && !teleported ? stepM : 0);
  const peakAltitudeM = Math.max(prev.peakAltitudeM, altM);
  const instantSpeed = !teleported && safeDt >= 0.05 ? stepM / safeDt : 0;
  const peakSpeedMps = Math.max(prev.peakSpeedMps, instantSpeed);
  const timeExploringS = prev.timeExploringS + safeDt;

  const currentG = computeCylinderGravityG(spec, altM);
  const minGravityG =
    currentG !== null
      ? prev.minGravityG === null
        ? currentG
        : Math.min(prev.minGravityG, currentG)
      : prev.minGravityG;

  let twilight = false;
  try {
    twilight = isTwilightDayFraction(tAt(spec, pos, timeS));
  } catch {
    twilight = false;
  }

  const totalDistM = walkDistanceM + flightDistanceM;
  const checks: Record<ExpeditionMilestoneId, boolean> = {
    'first-steps': walkDistanceM >= 10,
    'took-flight': flightDistanceM >= 25 || (!isWalk && altM >= 15),
    'one-km-foot': walkDistanceM >= 1_000,
    'ten-km-airborne': flightDistanceM >= 10_000,
    'high-altitude': peakAltitudeM >= 2_000,
    'coastal-shore': Math.abs(altM) <= 8 && totalDistM >= 5,
    'oneill-microgravity': spec.ends === 'caps' && minGravityG !== null && minGravityG < 0.5,
    'twilight-horizon': twilight,
  };

  const nextMilestones: Partial<Record<ExpeditionMilestoneId, number>> = { ...prev.milestones };
  const newlyUnlocked: ExpeditionMilestoneId[] = [];
  for (const def of EXPEDITION_MILESTONES) {
    if (nextMilestones[def.id] === undefined && checks[def.id]) {
      nextMilestones[def.id] = nowMs;
      newlyUnlocked.push(def.id);
    }
  }

  return {
    next: {
      walkDistanceM,
      flightDistanceM,
      peakAltitudeM,
      peakSpeedMps,
      timeExploringS,
      minGravityG,
      milestones: nextMilestones,
    },
    newlyUnlocked,
  };
}

function sanitizeRecord(raw: unknown): ExpeditionRecord {
  if (!raw || typeof raw !== 'object') return createEmptyExpeditionRecord();
  const o = raw as Record<string, unknown>;
  const num = (v: unknown, min = 0) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min ? v : min;
  const minGravityG =
    typeof o.minGravityG === 'number' && Number.isFinite(o.minGravityG) && o.minGravityG >= 0
      ? o.minGravityG
      : null;
  const milestones: Partial<Record<ExpeditionMilestoneId, number>> = {};
  if (o.milestones && typeof o.milestones === 'object') {
    const src = o.milestones as Record<string, unknown>;
    for (const def of EXPEDITION_MILESTONES) {
      const ts = src[def.id];
      if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
        milestones[def.id] = ts;
      }
    }
  }
  return {
    walkDistanceM: num(o.walkDistanceM),
    flightDistanceM: num(o.flightDistanceM),
    peakAltitudeM:
      typeof o.peakAltitudeM === 'number' && Number.isFinite(o.peakAltitudeM) ? o.peakAltitudeM : 0,
    peakSpeedMps: num(o.peakSpeedMps),
    timeExploringS: num(o.timeExploringS),
    minGravityG,
    milestones,
  };
}

/** Merges two per-ring journal records losslessly (for cross-tab `storage` sync). */
export function mergeExpeditionRecords(a: ExpeditionRecord, b: ExpeditionRecord): ExpeditionRecord {
  const milestones: Partial<Record<ExpeditionMilestoneId, number>> = { ...a.milestones };
  for (const def of EXPEDITION_MILESTONES) {
    const ta = a.milestones[def.id];
    const tb = b.milestones[def.id];
    if (ta !== undefined && tb !== undefined) milestones[def.id] = Math.min(ta, tb);
    else if (tb !== undefined) milestones[def.id] = tb;
  }
  const minGravityG =
    a.minGravityG !== null && b.minGravityG !== null
      ? Math.min(a.minGravityG, b.minGravityG)
      : (a.minGravityG ?? b.minGravityG);
  return {
    walkDistanceM: Math.max(a.walkDistanceM, b.walkDistanceM),
    flightDistanceM: Math.max(a.flightDistanceM, b.flightDistanceM),
    peakAltitudeM: Math.max(a.peakAltitudeM, b.peakAltitudeM),
    peakSpeedMps: Math.max(a.peakSpeedMps, b.peakSpeedMps),
    timeExploringS: Math.max(a.timeExploringS, b.timeExploringS),
    minGravityG,
    milestones,
  };
}

export function loadJournalStore(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): ExpeditionStorePayload {
  if (!storage || typeof storage.getItem !== 'function') return { v: 1, rings: {} };
  try {
    const raw = storage.getItem(EXPEDITION_JOURNAL_STORAGE_KEY);
    if (!raw) return { v: 1, rings: {} };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return { v: 1, rings: {} };
    const ringsRaw = (parsed as Record<string, unknown>).rings;
    const rings: Record<string, ExpeditionRecord> = {};
    if (ringsRaw && typeof ringsRaw === 'object') {
      for (const [k, val] of Object.entries(ringsRaw as Record<string, unknown>)) {
        if (k.trim()) rings[k] = sanitizeRecord(val);
      }
    }
    return { v: 1, rings };
  } catch {
    return { v: 1, rings: {} };
  }
}

export function saveJournalStore(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  store: ExpeditionStorePayload,
): boolean {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    storage.setItem(EXPEDITION_JOURNAL_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

export function formatDistanceMetric(meters: number): string {
  const safe = Math.max(0, Number.isFinite(meters) ? meters : 0);
  if (safe >= 1000) return `${(safe / 1000).toFixed(2)} km`;
  return `${Math.round(safe)} m`;
}

export function formatDurationMetric(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

/** Formats a clean, shareable Markdown travelogue postcard with deep-link URL. */
export function formatExpeditionTravelogue(input: {
  readonly worldName: string;
  readonly isCylinder: boolean;
  readonly record: ExpeditionRecord;
  readonly deepLinkUrl: string;
}): string {
  const { worldName, isCylinder, record, deepLinkUrl } = input;
  const unlocked = EXPEDITION_MILESTONES.filter((m) => record.milestones[m.id] !== undefined);
  const lines = [
    `# Arcward Expedition Travelogue — ${worldName}`,
    '',
    `- **Habitat:** ${isCylinder ? "O'Neill Cylinder" : 'Open Ringworld'}`,
    `- **Walk Distance:** ${formatDistanceMetric(record.walkDistanceM)}`,
    `- **Flight Distance:** ${formatDistanceMetric(record.flightDistanceM)}`,
    `- **Peak Altitude:** ${Math.round(record.peakAltitudeM)} m`,
    `- **Peak Speed:** ${record.peakSpeedMps.toFixed(1)} m/s`,
    `- **Time Exploring:** ${formatDurationMetric(record.timeExploringS)}`,
  ];
  if (isCylinder && record.minGravityG !== null) {
    lines.push(`- **Min Gravity Experienced:** ${record.minGravityG.toFixed(2)} g`);
  }
  lines.push(
    `- **Milestones (${unlocked.length}/${EXPEDITION_MILESTONES.length}):** ${
      unlocked.length > 0 ? unlocked.map((m) => m.label).join(', ') : 'None yet'
    }`,
    `- **Deep Link:** ${deepLinkUrl}`,
  );
  return lines.join('\n');
}

/**
 * Guards collision-free `Alt+Shift+1` (`Digit1`, explicitly rejecting bare `Digit1` ring-class
 * switch and `Shift+1`) against IME, repeat, editable/Shadow DOM targets, open modals, and `.aw-clean`.
 */
export function shouldIgnoreExpeditionJournalHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== 'Digit1') return true;
  const rawTarget =
    typeof e.composedPath === 'function' ? (e.composedPath()[0] ?? e.target) : e.target;
  if (
    isEditableKeyTarget(rawTarget as EventTarget | null | undefined) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null ||
        doc.querySelector('.aw-ui.aw-clean') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on minimal stubs.
    }
  }
  return false;
}
