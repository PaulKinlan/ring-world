// Runtime controller for `?flags=field-journal` (docs/tasks/field-journal.md, #1109):
// owns per-ring `FieldJournalLog`, private debounced OPFS/IDB `FieldJournalStore`,
// sim view/survey/discovery capture, `KeyJ` shortcut, exact `@arcward/address` jump/share,
// and `FIELD_JOURNAL_EVENT` / `FIELD_JOURNAL_READY_EVENT` UI bridge.
import { formatAddress } from '@arcward/address';
import {
  deltaPosS,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  type SurveyResult,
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
  type FieldJournalActionDetail,
  type FieldJournalPanelDetail,
  type FieldJournalStatus,
  type UiJournalEntry,
  type UiJournalSummary,
} from '@arcward/ui';
import { provinceBlendAt, type RingContext, ringContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { addressFromView, sectorOf } from '../world.ts';
import { createFieldJournalStore, type FieldJournalStore } from './store.ts';

export interface AttachFieldJournalOptions {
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

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const type = el.type?.toLowerCase();
  return (
    type !== 'range' &&
    type !== 'button' &&
    type !== 'checkbox' &&
    type !== 'radio' &&
    type !== 'submit' &&
    type !== 'reset' &&
    type !== 'file' &&
    type !== 'image' &&
    type !== 'color' &&
    type !== 'hidden'
  );
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos !== null &&
    pos !== undefined &&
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
    look !== null && look !== undefined && Number.isFinite(look[0]) && Number.isFinite(look[1])
  );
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
    readonly composedPath?: () => unknown[];
  },
  doc: Pick<Document, 'querySelector'> | undefined,
): boolean {
  if (!e || typeof e !== 'object') return true;
  if (
    e.defaultPrevented ||
    e.repeat ||
    e.isComposing ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey ||
    e.shiftKey
  ) {
    return true;
  }
  const pathTarget =
    typeof e.composedPath === 'function' ? (e.composedPath()[0] as EventTarget | undefined) : null;
  if (isEditableTarget(pathTarget ?? null) || isEditableTarget(e.target)) return true;
  if (isEditableTarget((doc as Document | undefined)?.activeElement ?? null)) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (doc.querySelector('dialog[open]')) return true;
      if (doc.querySelector('[aria-modal="true"]:not([hidden])')) return true;
      if (doc.querySelector('.aw-ui.aw-clean')) return true;
    } catch {
      // Ignore querySelector errors on stub documents.
    }
  }
  if ((doc as Document | undefined)?.documentElement?.classList?.contains('aw-clean')) {
    return true;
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
  const ds = deltaPosS(a, b, circumferenceM);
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
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const ownsStore = opts.store === undefined;
  const origin = opts.origin ?? win?.location?.origin ?? 'https://arcward.app';
  const copyText = opts.copyText ?? defaultCopyText;

  let stopped = false;
  let loadGen = 0;
  let store: FieldJournalStore | null = opts.store ?? null;
  const storePromise: Promise<FieldJournalStore | null> =
    opts.store !== undefined
      ? Promise.resolve(opts.store)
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

  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let log = new FieldJournalLog(activeRingKey, activeSpec?.circumferenceM);
  let resolveProvince: (pos: RingPos) => number = activeSpec
    ? buildProvinceResolver(activeSpec, opts.provinceIdAt)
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
      obs.event('journal.entry.add', { kind: 'province', provinceId });
      schedulePersist();
      return true;
    }
    return false;
  };

  const loadRing = async (spec: RingSpec): Promise<void> => {
    const gen = ++loadGen;
    const key = ringKey(spec);
    activeSpec = spec;
    activeRingKey = key;
    log = new FieldJournalLog(key, spec.circumferenceM);
    resolveProvince = buildProvinceResolver(spec, opts.provinceIdAt);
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
          obs.event('journal.snapshot.rejected', { ringKey: key });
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
      const ds = deltaPosS(lastOdometerPos, msg.pos, activeSpec.circumferenceM);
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
      obs.event('journal.entry.add', { kind: 'survey' });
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
      obs.event('journal.entry.add', { kind: 'landmark' });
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

    if (detail.action === 'clear-status') {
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

    if (detail.action === 'log-entry') {
      const rawKind: unknown = detail.kind;
      if (!isValidJournalEntryKind(rawKind) || rawKind === 'province') {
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
      const cleanTags = sanitizeJournalTags(detail.tags);
      const cleanGlyph: JournalBuilderGlyph | null = isValidJournalBuilderGlyph(detail.glyph)
        ? detail.glyph
        : null;
      const sec = sectorOf(spec, pose.pos);
      const out = recordWithEarlyBuffer({
        kind: detail.kind,
        pos: pose.pos,
        yawRad: pose.look[0],
        pitchRad: pose.look[1],
        provinceId: resolveProvince(pose.pos),
        sectorCode: sec.sector,
        elevationM: pose.pos.h,
        distanceM: 0,
        tags: cleanTags,
        glyph: cleanGlyph,
        simTimeS: lastSimTimeS,
        pinned: Boolean(detail.pinned),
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
      obs.event('journal.entry.add', {
        kind: detail.kind,
        hasGlyph: cleanGlyph !== null,
      });
      schedulePersist();
      lastStatus = { kind: 'ok', text: 'Field observation logged.' };
      publish();
      return;
    }

    if (detail.action === 'toggle-pin') {
      const updated = log.togglePinned(detail.id);
      if (!updated) return;
      schedulePersist();
      lastStatus = {
        kind: 'info',
        text: updated.pinned ? 'Entry pinned.' : 'Entry unpinned.',
      };
      publish();
      return;
    }

    if (detail.action === 'remove') {
      const removed = log.removeEntry(detail.id);
      if (!removed) return;
      obs.event('journal.entry.remove', { id: detail.id });
      schedulePersist();
      lastStatus = { kind: 'info', text: 'Entry removed.' };
      publish();
      return;
    }

    const target = log.get(detail.id);
    if (!target) return;

    if (detail.action === 'jump') {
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

    if (detail.action === 'copy-link') {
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

  doc?.addEventListener(FIELD_JOURNAL_ACTION_EVENT, onAction);
  doc?.addEventListener(FIELD_JOURNAL_READY_EVENT, onReady);
  win?.addEventListener('keydown', onKeyDown);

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
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      safeCall(offView);
      safeCall(offSurvey);
      safeCall(offDiscovery);
      safeCall(offRingChange);
      if (ownsStore && store) {
        const s = store;
        store = null;
        void s.flush().finally(() => s.dispose());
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
