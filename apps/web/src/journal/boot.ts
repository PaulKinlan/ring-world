// Runtime controller for `?flags=field-journal` (docs/tasks/field-journal.md, #1109):
// owns per-ring `FieldJournalLog`, private debounced OPFS/IDB `FieldJournalStore`,
// sim view/survey/discovery capture, `KeyJ` shortcut, exact `@arcward/address` jump/share,
// and `FIELD_JOURNAL_EVENT` / `FIELD_JOURNAL_READY_EVENT` UI bridge.
import { formatAddress } from '@arcward/address';
import {
  deltaPosS,
  floorMod,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  type SurveyResult,
  TILE_BASE_M,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import {
  FieldJournalLog,
  isValidJournalBuilderGlyph,
  isValidJournalEntryKind,
  JOURNAL_AUTHOR_LOCAL,
  JOURNAL_TELEPORT_SKIP_M,
  type JournalBuilderGlyph,
  type JournalEntryKind,
  type JournalFieldTag,
  sanitizeJournalTags,
} from '@arcward/sim';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  FIELD_JOURNAL_EVENT,
  FIELD_JOURNAL_READY_EVENT,
  FIELD_JOURNAL_ROW_NOTE_EVENT,
  type FieldJournalActionDetail,
  type FieldJournalPanelDetail,
  type FieldJournalRowNoteDetail,
  type FieldJournalStatus,
  type UiJournalEntry,
  type UiJournalSummary,
} from '@arcward/ui';
import { provinceBlendAt, type RingContext, ringContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { addressFromView, sectorOf } from '../world.ts';
import { FIELD_JOURNAL_ENTRY_NOTE_EVENT, type FieldJournalEntryNoteDetail } from './note-event.ts';
import { createFieldJournalStore, type FieldJournalStore } from './store.ts';

export interface AttachFieldJournalOptions {
  readonly showTrigger?: boolean;
  readonly doc?: Document;
  readonly win?: Window;
  readonly store?: FieldJournalStore;
  readonly origin?: string;
  readonly provinceIdAt?: (spec: RingSpec, pos: RingPos) => number;
  readonly copyText?: (text: string) => Promise<void>;
}

export interface FieldJournalController {
  stop(): void;
}

const PROVINCE_SAMPLE_STEP_M = 25;
const SURVEY_DEDUP_TIME_S = 4;
const SURVEY_DEDUP_DIST_M = 20;
const LANDMARK_DEDUP_DIST_M = 15;
const DEFAULT_JOURNAL_ORIGIN = 'https://arcward.app';

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

function readOwnPos(raw: unknown): RingPos | null {
  const ts0 = ownProp(raw, 'ts0');
  const s = ownProp(raw, 's');
  const u = ownProp(raw, 'u');
  const h = ownProp(raw, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isFinite(ts0) ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    typeof h !== 'number' ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return { ts0, s, u, h };
}

/** Validates an `http:` / `https:` origin string without ASCII/C1 control characters. */
export function parseSafeJournalOrigin(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_JOURNAL_ORIGIN;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 256) return DEFAULT_JOURNAL_ORIGIN;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) return DEFAULT_JOURNAL_ORIGIN;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return DEFAULT_JOURNAL_ORIGIN;
    if (!parsed.origin || parsed.origin === 'null') return DEFAULT_JOURNAL_ORIGIN;
    return parsed.origin;
  } catch {
    return DEFAULT_JOURNAL_ORIGIN;
  }
}

/** Overflow-safe modular `absS` in `[0, circM)` (finite at `ts0 = 1e305`, `s = 1e308`, `-0 -> 0`). */
export function wrapFieldJournalAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return 0;
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const rawTs0 = Number.isFinite(pos.ts0) ? Math.trunc(pos.ts0) : 0;
  const rawS = Number.isFinite(pos.s) ? pos.s : 0;
  const tilesPerRing = circM / TILE_BASE_M;
  const tilePart = Number.isInteger(tilesPerRing)
    ? floorMod(rawTs0, tilesPerRing) * TILE_BASE_M
    : floorMod(rawTs0, circM) * TILE_BASE_M;
  const tileWrapped = Number.isFinite(tilePart) ? floorMod(tilePart, circM) : 0;
  const sWrapped = Number.isFinite(rawS) ? floorMod(rawS, circM) : 0;
  const sum = tileWrapped + sWrapped;
  const wrapped = Number.isFinite(sum) ? floorMod(sum, circM) : floorMod(tileWrapped, circM);
  return normZero(wrapped);
}

/** Overflow-safe shortest signed `s` delta across a ring (finite at `ts0 = 1e305`, `s = 1e308`). */
export function safeFieldJournalDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circM: number,
): number {
  if (
    !from ||
    typeof from !== 'object' ||
    Array.isArray(from) ||
    !to ||
    typeof to !== 'object' ||
    Array.isArray(to) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return 0;
  }
  if (
    Number.isFinite(from.ts0) &&
    Number.isFinite(to.ts0) &&
    Number.isFinite(from.s) &&
    Number.isFinite(to.s) &&
    Math.abs(from.ts0) <= 1e11 &&
    Math.abs(to.ts0) <= 1e11 &&
    Math.abs(from.s) <= circM * 4 &&
    Math.abs(to.s) <= circM * 4
  ) {
    const fast = deltaPosS(from, to, circM);
    if (Number.isFinite(fast)) return normZero(fast);
  }
  const a = wrapFieldJournalAbsS(from, circM);
  const b = wrapFieldJournalAbsS(to, circM);
  let d = floorMod(b - a, circM);
  if (d > circM * 0.5) d -= circM;
  return normZero(d);
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos !== null &&
    pos !== undefined &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function isFiniteLook(
  look: readonly [number, number] | null | undefined,
): look is readonly [number, number] {
  return (
    Array.isArray(look) && look.length >= 2 && Number.isFinite(look[0]) && Number.isFinite(look[1])
  );
}

function safeObsEvent(name: string, fields: Record<string, unknown>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Isolate telemetry failures.
  }
}

function safeRingKeyStr(spec: RingSpec | undefined): string {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return '';
  try {
    const k = ringKey(spec);
    return typeof k === 'string' ? k : '';
  } catch {
    return '';
  }
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown errors so remaining disposers and store flush still run.
  }
}

/**
 * Guards `KeyJ` so typing in fields, open modal `<dialog>`s, modified shortcuts,
 * key-repeat, already-prevented events, and `.aw-clean` view never trigger the journal.
 */
export function shouldIgnoreJournalHotkey(
  e: Pick<
    KeyboardEvent,
    'defaultPrevented' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'
  > & {
    readonly isComposing?: boolean;
    readonly keyCode?: number;
    readonly composedPath?: () => unknown[];
  },
  doc: Pick<Document, 'querySelector'> | undefined,
): boolean {
  if (!e || typeof e !== 'object') return true;
  if (
    e.defaultPrevented ||
    e.repeat ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey
  ) {
    return true;
  }
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i] as EventTarget | null | undefined)) return true;
        }
      }
    } catch {
      // Ignore restricted composedPath() throws.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
  if (isEditableKeyTarget((doc as Document | undefined)?.activeElement ?? null)) return true;
  try {
    if (hasOpenModalDialog(doc)) return true;
    const fullDoc = doc as Document | undefined;
    if (fullDoc?.documentElement?.classList?.contains('aw-clean')) return true;
    if (fullDoc?.body?.classList?.contains('aw-clean')) return true;
    if (typeof doc?.querySelector === 'function') {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])')) return true;
      if (doc.querySelector('.aw-ui.aw-clean')) return true;
      if (doc.querySelector('.aw-clean')) return true;
    }
  } catch {
    // Ignore querySelector errors on stub documents.
  }
  return false;
}

function horizontalDist(a: RingPos, b: RingPos, circumferenceM: number): number {
  if (
    !isFinitePos(a) ||
    !isFinitePos(b) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const ds = safeFieldJournalDeltaS(a, b, circumferenceM);
  const du = b.u - a.u;
  return Math.hypot(ds, du);
}

function defaultCopyText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return Promise.reject(new Error('clipboard-unavailable'));
}

function buildProvinceResolver(
  spec: RingSpec,
  override?: (spec: RingSpec, pos: RingPos) => number,
): (pos: RingPos) => number {
  if (override) {
    return (pos) => {
      try {
        const id = override(spec, pos);
        return Number.isSafeInteger(id) && id >= 0 ? id : -1;
      } catch {
        return -1;
      }
    };
  }
  let ctx: RingContext | null = null;
  let attempted = false;
  return (pos) => {
    if (!attempted) {
      attempted = true;
      try {
        ctx = ringContext(spec);
      } catch {
        ctx = null;
      }
    }
    if (!ctx) return -1;
    try {
      const blend = provinceBlendAt(ctx, pos.ts0, pos.s, pos.u);
      const cellS = Math.max(0, Math.floor(blend.cellS));
      const cellU = Math.max(0, Math.min(7, Math.floor(blend.cellU) + 4));
      return cellS * 8 + cellU;
    } catch {
      return -1;
    }
  };
}

function surveyTagsFromResult(result: SurveyResult): JournalFieldTag[] {
  const tags: JournalFieldTag[] = [];
  if (result.water) tags.push('water-source');
  if (result.kind === 'arch') tags.push('arch-crossing');
  if (result.artificial) tags.push('builder-ruin');
  if (tags.length === 0) tags.push('vista');
  return tags;
}

/**
 * Attaches the `?flags=field-journal` Expedition Field Journal runtime bridge.
 * Strictly isolated per `RingKey` with private OPFS/IDB persistence and zero free-text fields.
 */
export function attachFieldJournal(
  app: App,
  opts: AttachFieldJournalOptions = {},
): FieldJournalController {
  const safeOpts: AttachFieldJournalOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const ownsStore = safeOpts.store === undefined;
  const showTrigger = safeOpts.showTrigger !== false;
  const origin = parseSafeJournalOrigin(safeOpts.origin ?? win?.location?.origin);
  const copyText = typeof safeOpts.copyText === 'function' ? safeOpts.copyText : defaultCopyText;
  const provinceIdAt =
    typeof safeOpts.provinceIdAt === 'function' ? safeOpts.provinceIdAt : undefined;

  let stopped = false;
  let loadGen = 0;
  let store: FieldJournalStore | null = safeOpts.store ?? null;
  const storePromise: Promise<FieldJournalStore | null> =
    safeOpts.store !== undefined
      ? Promise.resolve(safeOpts.store)
      : createFieldJournalStore().then(
          (created) => {
            if (stopped) {
              created.dispose();
              return null;
            }
            store = created;
            return created;
          },
          () => null,
        );

  let activeSpec: RingSpec | undefined = app?.spec;
  let activeRingKey = safeRingKeyStr(activeSpec);
  let log = new FieldJournalLog(activeRingKey, activeSpec?.circumferenceM);
  let resolveProvince: (pos: RingPos) => number = activeSpec
    ? buildProvinceResolver(activeSpec, provinceIdAt)
    : () => -1;

  let lastPose: { pos: RingPos; look: readonly [number, number] } | null = null;
  let lastOdometerPos: RingPos | null = null;
  let lastProvinceSamplePos: RingPos | null = null;
  let lastSimTimeS = 0;
  let lastSurveyTimeS = -1_000;
  let lastSurveyPos: RingPos | null = null;
  let lastStatus: FieldJournalStatus | null = null;
  let hydrating = false;
  let earlyTravelDistanceM = 0;
  let earlyEntries: Array<{
    kind: JournalEntryKind;
    pos: RingPos;
    yawRad: number;
    pitchRad: number;
    provinceId: number;
    sectorCode: string;
    elevationM: number;
    distanceM: number;
    tags: readonly JournalFieldTag[];
    glyph: JournalBuilderGlyph | null;
    simTimeS: number;
    pinned: boolean;
  }> = [];

  const currentPose = (): { pos: RingPos; look: readonly [number, number] } | null => {
    try {
      const live = app.readLiveView?.();
      if (live && isFinitePos(live.pos) && isFiniteLook(live.look)) {
        return { pos: live.pos, look: live.look };
      }
    } catch {
      // Fall back to snapshot/cached pose if readLiveView throws.
    }
    try {
      const cur = app.readCurrentView?.();
      if (cur && isFinitePos(cur.pos) && isFiniteLook(cur.look)) {
        return { pos: cur.pos, look: cur.look };
      }
    } catch {
      // Fall back to last cached pose if readCurrentView throws.
    }
    return lastPose;
  };

  const schedulePersist = (): void => {
    if (stopped || !activeRingKey || !store) return;
    const key = activeRingKey;
    const targetLog = log;
    store.scheduleSave(key, () => (targetLog.ringKey === key ? targetLog.exportSnapshot() : null));
  };

  const formatEntryAddress = (
    spec: RingSpec,
    pos: RingPos,
    yawRad: number,
    pitchRad: number,
    simTimeS: number,
  ): string => {
    const addr = addressFromView(spec, app.address, {
      pos,
      look: [yawRad, pitchRad],
      timeS: simTimeS,
    });
    return formatAddress(addr);
  };

  const publish = (extra: { openDialog?: boolean } = {}): void => {
    if (stopped || !doc) return;
    const spec = activeSpec;
    if (!spec) return;
    const pose = currentPose();
    const originPos = pose?.pos ?? null;
    const queried = log.queryEntries({ sort: 'newest' }, spec, originPos);
    const entries: UiJournalEntry[] = queried.map((item) => {
      const e = item.entry;
      const addrPath = formatEntryAddress(spec, e.pos, e.yawRad, e.pitchRad, e.simTimeS);
      return {
        id: e.id,
        seq: e.seq,
        kind: e.kind,
        addressLabel: addrPath,
        provinceId: e.provinceId,
        sectorCode: e.sectorCode,
        elevationM: e.elevationM,
        distanceM: item.distanceM,
        tags: e.tags,
        glyph: e.glyph,
        simTimeS: e.simTimeS,
        pinned: e.pinned,
      };
    });

    const sum = log.summary();
    const summary: UiJournalSummary = {
      ringLabel: spec.name,
      totalEntries: sum.totalEntries,
      pinnedCount: sum.pinnedCount,
      visitedProvinceCount: sum.visitedProvinceCount,
      decodedGlyphCount: sum.decodedGlyphCount,
      distanceTraveledM: sum.distanceTraveledM,
      glyphSightings: sum.glyphSightings,
    };

    const detail: FieldJournalPanelDetail = {
      active: true,
      showTrigger,
      ...(extra.openDialog ? { openDialog: true } : {}),
      entries,
      summary,
      status: lastStatus,
    };
    safeCall(() =>
      doc.dispatchEvent(new CustomEvent<FieldJournalPanelDetail>(FIELD_JOURNAL_EVENT, { detail })),
    );
  };

  const recordWithEarlyBuffer = (req: {
    kind: JournalEntryKind;
    pos: RingPos;
    yawRad: number;
    pitchRad: number;
    provinceId: number;
    sectorCode: string;
    elevationM: number;
    distanceM: number;
    tags: readonly JournalFieldTag[];
    glyph: JournalBuilderGlyph | null;
    simTimeS: number;
    pinned: boolean;
  }) => {
    const out = log.recordEntry({
      ...req,
      author: JOURNAL_AUTHOR_LOCAL,
    });
    if (out.ok && hydrating) {
      earlyEntries.push({
        ...req,
        pos: { ...req.pos },
        tags: [...req.tags],
      });
    }
    return out;
  };

  const checkProvinceVisit = (pos: RingPos, look: readonly [number, number]): boolean => {
    const spec = activeSpec;
    if (!spec) return false;
    if (
      lastProvinceSamplePos !== null &&
      horizontalDist(lastProvinceSamplePos, pos, spec.circumferenceM) < PROVINCE_SAMPLE_STEP_M
    ) {
      return false;
    }
    lastProvinceSamplePos = { ...pos };
    const provinceId = resolveProvince(pos);
    if (provinceId < 0 || log.hasVisitedProvince(provinceId)) return false;

    const sec = sectorOf(spec, pos);
    const out = log.recordProvinceVisit(provinceId, pos, lastSimTimeS, {
      yawRad: look[0],
      pitchRad: look[1],
      sectorCode: sec.sector,
      elevationM: pos.h,
      tags: ['vista'],
      author: JOURNAL_AUTHOR_LOCAL,
    });
    if (out?.ok) {
      if (hydrating) {
        earlyEntries.push({
          kind: 'province',
          pos: { ...pos },
          yawRad: look[0],
          pitchRad: look[1],
          provinceId,
          sectorCode: sec.sector,
          elevationM: pos.h,
          distanceM: 0,
          tags: ['vista'],
          glyph: null,
          simTimeS: lastSimTimeS,
          pinned: false,
        });
      }
      safeObsEvent('journal.entry.add', { kind: 'province', provinceId });
      schedulePersist();
      return true;
    }
    return false;
  };

  const loadRing = async (spec: RingSpec): Promise<void> => {
    const gen = ++loadGen;
    const key = safeRingKeyStr(spec);
    activeSpec = spec;
    activeRingKey = key;
    log = new FieldJournalLog(key, spec.circumferenceM);
    resolveProvince = buildProvinceResolver(spec, provinceIdAt);
    lastOdometerPos = null;
    lastProvinceSamplePos = null;
    lastSurveyTimeS = -1_000;
    lastSurveyPos = null;
    lastStatus = null;
    earlyEntries = [];
    earlyTravelDistanceM = 0;
    hydrating = true;
    publish();

    const activeStore = store ?? (await storePromise);
    if (stopped || gen !== loadGen) return;

    let imported = false;
    if (activeStore) {
      let snap = null;
      try {
        snap = await activeStore.load(key);
      } catch {
        snap = null;
      }
      if (stopped || gen !== loadGen) return;
      if (snap) {
        imported = log.importSnapshot(snap);
        if (!imported) {
          safeObsEvent('journal.snapshot.rejected', { ringKey: key });
        }
      }
    }

    hydrating = false;
    const buffered = earlyEntries;
    earlyEntries = [];
    const bufferedTravelM = earlyTravelDistanceM;
    earlyTravelDistanceM = 0;
    let replayed = false;
    if (imported) {
      if (bufferedTravelM > 0) {
        log.addTravelDistanceM(bufferedTravelM);
        replayed = true;
      }
      for (const item of buffered) {
        if (item.kind === 'province' && log.hasVisitedProvince(item.provinceId)) continue;
        const out = log.recordEntry({ ...item, author: JOURNAL_AUTHOR_LOCAL });
        if (out.ok) replayed = true;
      }
    }
    if (replayed) schedulePersist();

    const pose = currentPose();
    if (pose) {
      checkProvinceVisit(pose.pos, pose.look);
    }
    publish();
  };

  const offView = app.sim?.on('view', (msg) => {
    if (stopped || !activeSpec) return;
    if (!isFinitePos(msg.pos) || !isFiniteLook(msg.look)) return;
    lastPose = { pos: msg.pos, look: msg.look };
    if (Number.isFinite(msg.timeS) && msg.timeS >= 0) {
      lastSimTimeS = msg.timeS;
    }

    let dirty = false;
    if (
      lastOdometerPos !== null &&
      Number.isFinite(activeSpec.circumferenceM) &&
      activeSpec.circumferenceM > 0
    ) {
      const ds = safeFieldJournalDeltaS(lastOdometerPos, msg.pos, activeSpec.circumferenceM);
      const du = msg.pos.u - lastOdometerPos.u;
      const dh = msg.pos.h - lastOdometerPos.h;
      const stepM = Math.hypot(ds, du, dh);
      if (Number.isFinite(stepM) && stepM > 0.25 && stepM <= JOURNAL_TELEPORT_SKIP_M) {
        log.addTravelDistanceM(stepM);
        if (hydrating) earlyTravelDistanceM += stepM;
        dirty = true;
      }
    }
    lastOdometerPos = { ...msg.pos };

    const newProvince = checkProvinceVisit(msg.pos, msg.look);
    if (dirty) schedulePersist();
    if (newProvince || dirty) publish();
  });

  const offSurvey = app.sim?.on('survey', (msg) => {
    if (stopped || !activeSpec || !msg || typeof msg !== 'object') return;
    if (msg.kind !== 'ground' && msg.kind !== 'arch') return;
    const pose = currentPose();
    if (!pose) return;
    const dt = lastSimTimeS - lastSurveyTimeS;
    if (
      lastSurveyPos !== null &&
      dt >= 0 &&
      dt < SURVEY_DEDUP_TIME_S &&
      horizontalDist(lastSurveyPos, pose.pos, activeSpec.circumferenceM) < SURVEY_DEDUP_DIST_M
    ) {
      return;
    }
    lastSurveyTimeS = lastSimTimeS;
    lastSurveyPos = { ...pose.pos };

    const sec = sectorOf(activeSpec, pose.pos);
    const distanceM =
      typeof msg.distanceM === 'number' && Number.isFinite(msg.distanceM) ? msg.distanceM : 0;
    const out = recordWithEarlyBuffer({
      kind: 'survey',
      pos: pose.pos,
      yawRad: pose.look[0],
      pitchRad: pose.look[1],
      provinceId: resolveProvince(pose.pos),
      sectorCode: typeof msg.sector === 'string' ? msg.sector : sec.sector,
      elevationM: pose.pos.h,
      distanceM,
      tags: surveyTagsFromResult(msg),
      glyph: null,
      simTimeS: lastSimTimeS,
      pinned: false,
    });
    if (out.ok) {
      safeObsEvent('journal.entry.add', { kind: 'survey' });
      schedulePersist();
      publish();
    }
  });

  const offDiscovery = app.sim?.on('discovery', (msg) => {
    if (stopped || !activeSpec || !msg.entry || !isFinitePos(msg.entry.pos)) return;
    const entryPos = msg.entry.pos;
    const nearby = log.queryEntries(
      { kind: 'landmark', maxDistM: LANDMARK_DEDUP_DIST_M, limit: 1 },
      activeSpec,
      entryPos,
    );
    if (nearby.length > 0) return;

    const sec = sectorOf(activeSpec, entryPos);
    const out = recordWithEarlyBuffer({
      kind: 'landmark',
      pos: entryPos,
      yawRad: lastPose?.look[0] ?? 0,
      pitchRad: lastPose?.look[1] ?? 0,
      provinceId: resolveProvince(entryPos),
      sectorCode: sec.sector,
      elevationM: entryPos.h,
      distanceM: 0,
      tags: ['vista'],
      glyph: null,
      simTimeS: lastSimTimeS,
      pinned: false,
    });
    if (out.ok) {
      safeObsEvent('journal.entry.add', { kind: 'landmark' });
      schedulePersist();
      publish();
    }
  });

  const offRingChange = app.onRingChange?.((next) => {
    if (stopped || !next?.spec) return;
    if (store) void store.flush();
    void loadRing(next.spec);
  });

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<FieldJournalActionDetail | undefined>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const action = ownProp(detail, 'action');

    if (action === 'clear-status') {
      lastStatus = null;
      publish();
      return;
    }

    const spec = activeSpec;
    if (!spec) {
      lastStatus = { kind: 'error', text: 'Wait for the ring to load.' };
      publish();
      return;
    }

    const writeJournalEntry = (entryReq: {
      readonly kind: JournalEntryKind;
      readonly pos: RingPos;
      readonly yawRad: number;
      readonly pitchRad: number;
      readonly distanceM: number;
      readonly tags: readonly JournalFieldTag[];
      readonly glyph: JournalBuilderGlyph | null;
      readonly simTimeS: number;
      readonly pinned: boolean;
      readonly okText: string;
    }): void => {
      const sec = sectorOf(spec, entryReq.pos);
      const out = recordWithEarlyBuffer({
        kind: entryReq.kind,
        pos: entryReq.pos,
        yawRad: entryReq.yawRad,
        pitchRad: entryReq.pitchRad,
        provinceId: resolveProvince(entryReq.pos),
        sectorCode: sec.sector,
        elevationM: entryReq.pos.h,
        distanceM: entryReq.distanceM,
        tags: entryReq.tags,
        glyph: entryReq.glyph,
        simTimeS: entryReq.simTimeS,
        pinned: entryReq.pinned,
      });
      if (!out.ok) {
        lastStatus = {
          kind: 'error',
          text:
            out.reason === 'ring-full-pinned'
              ? 'All 512 journal slots are pinned. Unpin or remove one first.'
              : 'Could not log entry at current coordinates.',
        };
        publish();
        return;
      }
      safeObsEvent('journal.entry.add', {
        kind: entryReq.kind,
        hasGlyph: entryReq.glyph !== null,
      });
      schedulePersist();
      lastStatus = { kind: 'ok', text: entryReq.okText };
      publish();
    };

    if (action === 'log-entry') {
      const rawKind: unknown = ownProp(detail, 'kind');
      if (
        !isValidJournalEntryKind(rawKind) ||
        rawKind === 'province' ||
        rawKind === 'lap' ||
        rawKind === 'journey'
      ) {
        lastStatus = { kind: 'error', text: 'Choose a valid journal entry kind.' };
        publish();
        return;
      }
      const pose = currentPose();
      if (!pose) {
        lastStatus = { kind: 'error', text: 'Waiting for live ring coordinates.' };
        publish();
        return;
      }
      const cleanTags = sanitizeJournalTags(ownProp(detail, 'tags'));
      const rawGlyph = ownProp(detail, 'glyph');
      const cleanGlyph: JournalBuilderGlyph | null = isValidJournalBuilderGlyph(rawGlyph)
        ? rawGlyph
        : null;
      writeJournalEntry({
        kind: rawKind,
        pos: pose.pos,
        yawRad: pose.look[0],
        pitchRad: pose.look[1],
        distanceM: 0,
        tags: cleanTags,
        glyph: cleanGlyph,
        simTimeS: lastSimTimeS,
        pinned: Boolean(ownProp(detail, 'pinned')),
        okText: 'Field observation logged.',
      });
      return;
    }

    if (action === 'record-lap' || action === 'record-journey') {
      const pose = currentPose();
      const pos = readOwnPos(ownProp(detail, 'pos')) ?? pose?.pos ?? null;
      if (!pos) {
        lastStatus = { kind: 'error', text: 'Waiting for live ring coordinates.' };
        publish();
        return;
      }
      const rawTime = ownProp(detail, 'simTimeS');
      const simTimeS =
        typeof rawTime === 'number' && Number.isFinite(rawTime) && rawTime >= 0
          ? rawTime
          : lastSimTimeS;
      const yawRad = pose?.look[0] ?? 0;
      const pitchRad = pose?.look[1] ?? 0;
      if (action === 'record-lap') {
        const rawLen = ownProp(detail, 'lapLengthM');
        if (typeof rawLen !== 'number' || !Number.isFinite(rawLen) || rawLen <= 0) {
          lastStatus = { kind: 'error', text: 'Wait for a valid lap length.' };
          publish();
          return;
        }
        writeJournalEntry({
          kind: 'lap',
          pos,
          yawRad,
          pitchRad,
          distanceM: rawLen,
          tags: [],
          glyph: null,
          simTimeS,
          pinned: true,
          okText: 'Lap logged in field journal.',
        });
        return;
      }
      writeJournalEntry({
        kind: 'journey',
        pos,
        yawRad,
        pitchRad,
        distanceM: 0,
        tags: [],
        glyph: null,
        simTimeS,
        pinned: true,
        okText: 'Journey chapter logged.',
      });
      return;
    }

    const rawId = ownProp(detail, 'id');
    if (typeof rawId !== 'string' || rawId.length === 0) return;

    if (action === 'toggle-pin') {
      const updated = log.togglePinned(rawId);
      if (!updated) return;
      schedulePersist();
      lastStatus = {
        kind: 'info',
        text: updated.pinned ? 'Entry pinned.' : 'Entry unpinned.',
      };
      publish();
      return;
    }

    if (action === 'remove') {
      const removed = log.removeEntry(rawId);
      if (!removed) return;
      safeObsEvent('journal.entry.remove', { id: rawId });
      schedulePersist();
      lastStatus = { kind: 'info', text: 'Entry removed.' };
      publish();
      return;
    }

    const target = log.get(rawId);
    if (!target) return;

    if (action === 'jump') {
      safeCall(() =>
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'teleport',
          pos: target.pos,
          look: [target.yawRad, target.pitchRad],
        }),
      );
      safeCall(() =>
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'debugHop',
          kind: 'ground',
        }),
      );
      lastStatus = { kind: 'ok', text: `Jumped to ${target.sectorCode || 'logged site'}.` };
      publish();
      return;
    }

    if (action === 'copy-link') {
      const path = formatEntryAddress(
        spec,
        target.pos,
        target.yawRad,
        target.pitchRad,
        target.simTimeS,
      );
      const url = `${origin}${path}`;
      let copyPromise: Promise<void>;
      try {
        copyPromise = Promise.resolve(copyText(url));
      } catch (err) {
        copyPromise = Promise.reject(err);
      }
      void copyPromise.then(
        () => {
          if (stopped) return;
          lastStatus = { kind: 'ok', text: 'Exact ring address copied.' };
          publish();
        },
        () => {
          if (stopped) return;
          lastStatus = { kind: 'error', text: 'Clipboard unavailable for address link.' };
          publish();
        },
      );
    }
  };

  const onReady = (): void => {
    if (!stopped) publish();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || e.code !== 'KeyJ') return;
    if (shouldIgnoreJournalHotkey(e, doc)) return;
    e.preventDefault();
    publish({ openDialog: true });
  };

  const onRowNote = (ev: Event): void => {
    if (stopped || !doc) return;
    const spec = activeSpec;
    if (!spec) return;
    const detail = (ev as CustomEvent<FieldJournalRowNoteDetail | undefined>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const rowEntry = ownProp(detail, 'entry');
    const id = ownProp(rowEntry, 'id');
    if (typeof id !== 'string' || id.length === 0) return;
    const stored = log.get(id);
    if (!stored) return;
    const entryDetail: FieldJournalEntryNoteDetail = {
      entry: {
        id: stored.id,
        kind: stored.kind,
        spec,
        pos: { ...stored.pos },
        look: [stored.yawRad, stored.pitchRad],
        simTimeS: stored.simTimeS,
        provinceId: stored.provinceId,
        sectorCode: stored.sectorCode,
        elevationM: stored.elevationM,
      },
      text: '',
    };
    safeCall(() =>
      doc.dispatchEvent(
        new CustomEvent<FieldJournalEntryNoteDetail>(FIELD_JOURNAL_ENTRY_NOTE_EVENT, {
          detail: entryDetail,
        }),
      ),
    );
    if (typeof entryDetail.text === 'string' && entryDetail.text.trim().length > 0) {
      detail.text = entryDetail.text;
    }
  };

  const onOpenFieldJournal = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    publish({ openDialog: true });
  };

  safeCall(() => doc?.addEventListener(FIELD_JOURNAL_ACTION_EVENT, onAction));
  safeCall(() => doc?.addEventListener(FIELD_JOURNAL_READY_EVENT, onReady));
  safeCall(() => doc?.addEventListener(FIELD_JOURNAL_ROW_NOTE_EVENT, onRowNote));
  safeCall(() => doc?.addEventListener('arcward:open-field-journal', onOpenFieldJournal));
  safeCall(() => win?.addEventListener('keydown', onKeyDown));

  if (activeSpec) {
    void loadRing(activeSpec);
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      loadGen++;
      lastPose = null;
      lastOdometerPos = null;
      lastProvinceSamplePos = null;
      lastSurveyPos = null;
      earlyEntries = [];
      safeCall(() => doc?.removeEventListener(FIELD_JOURNAL_ACTION_EVENT, onAction));
      safeCall(() => doc?.removeEventListener(FIELD_JOURNAL_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(FIELD_JOURNAL_ROW_NOTE_EVENT, onRowNote));
      safeCall(() => doc?.removeEventListener('arcward:open-field-journal', onOpenFieldJournal));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      safeCall(offView);
      safeCall(offSurvey);
      safeCall(offDiscovery);
      safeCall(offRingChange);
      if (ownsStore && store) {
        const s = store;
        store = null;
        void s
          .flush()
          .catch(() => {})
          .finally(() => safeCall(() => s.dispose()));
      }
      if (doc) {
        safeCall(() =>
          doc.dispatchEvent(
            new CustomEvent<FieldJournalPanelDetail>(FIELD_JOURNAL_EVENT, {
              detail: { active: false },
            }),
          ),
        );
      }
    },
  };
}
