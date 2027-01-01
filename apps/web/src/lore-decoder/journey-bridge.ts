// Lifecycle coordinator for connected Builder journey clues (`#5979`), extracted from
// `lore-decoder/boot.ts` so runtime clue discovery, persistence, journal logging, and
// UI management stay cleanly modular (`<= 600` LOC).
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  type FieldJournalActionDetail,
  type UiJournalBuilderGlyph,
  type UiJournalFieldTag,
} from '@arcward/ui';
import type { LoreConceptId, RingContext, RingHistory, SiteInscription } from '@arcward/worldgen';
import type { App } from '../app.ts';
import type { FieldJournalController } from '../journal/boot.ts';
import {
  LORE_CLUE_DISCOVERED_EVENT,
  LORE_CLUE_RECORDED_EVENT,
  LORE_JOURNEY_CLUE_EVENT,
  LORE_SET_WAYPOINT_EVENT,
  type LoreJourneyClueEventDetail,
  type LoreJourneyClueSummary,
} from './types.ts';

function isLoreSubflagOptedOut(flags: readonly string[] | undefined, flag: string): boolean {
  return Array.isArray(flags) && (flags.includes(`no-${flag}`) || flags.includes(`-${flag}`));
}

import { mountLoreClueUi } from './clue-ui.ts';
import { createLoreExpeditionBridge } from './expedition-bridge.ts';
import {
  journeyDistanceM,
  LORE_CLUE_ARRIVAL_RANGE_M,
  resolveReachableJourneyClue,
} from './journey-clue.ts';
import {
  type LoreJourneyClueRecord,
  type LoreProgressRecord,
  MAX_LORE_VISITED_TARGETS,
} from './store.ts';
import { startStudySearch } from './study-client.ts';
import type { StudyResult } from './study-search.ts';

interface LoreJourneyBridgeDeps {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly getSpec: () => RingSpec | undefined;
  readonly getCtx: () => RingContext | null;
  readonly getHistory: () => RingHistory | null;
  readonly getCurrentKey: () => string;
  readonly getCurrentLabel: () => string;
  readonly getDecodedSet: () => ReadonlySet<LoreConceptId>;
  readonly getProgress: () => LoreProgressRecord;
  readonly setProgress: (next: LoreProgressRecord) => void;
  readonly persistProgress: () => void;
  readonly getLocalInscriptions: () => readonly SiteInscription[];
  readonly currentViewPos: () => RingPos;
  readonly sanitizePos: (pos: RingPos | null | undefined) => RingPos;
  readonly isCleanView: () => boolean;
  readonly hideWhisperPill: () => void;
  readonly openDecoderDialog: () => void;
  readonly dispatchDocEvent: (type: string, detail: unknown) => void;
  /** Adds glyphs to the player's decoded set (the expedition's reward, #5985). */
  readonly learnConcepts: (concepts: readonly LoreConceptId[]) => void;
  readonly showWhisper: (text: string) => void;
  readonly onCompassClueRegistered?: (clue: LoreJourneyClueSummary) => void;
  readonly onCompassStateChange?: () => void;
}

interface LoreJourneyBridge {
  onHydrateBegin(): void;
  onHydrateReady(storedClue: LoreJourneyClueSummary | null): void;
  checkClueArrival(pos: RingPos): void;
  maybeResolveAndOfferClue(
    anchorSiteId: string,
    anchorPos: RingPos,
    showCard: boolean,
  ): LoreJourneyClueSummary | null;
  recordCurrentClue(): boolean;
  onFirstLightNext(ev: Event): void;
  onFirstLightDismissSeed(ev: Event): void;
  onOpenJourneyClue(): void;
  hideCard(): void;
  getJourneyClue(): LoreJourneyClueSummary | null;
  stop(emitClearForKey: string): void;
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate external callback failures.
  }
}

export function createLoreJourneyBridge(deps: LoreJourneyBridgeDeps): LoreJourneyBridge {
  const { app, doc, win } = deps;
  let stopped = false;
  let ringGeneration = 0;
  let cancelStudy: (() => void) | null = null;
  let offeredClue: LoreJourneyClueSummary | null = null;
  let offeredGlyph: UiJournalBuilderGlyph | null = null;
  let offeredTags: readonly UiJournalFieldTag[] = [];
  let firstLightTargetPos: RingPos | null = null;
  let lazyJournalHandle: FieldJournalController | null = null;
  let lazyJournalLoading = false;
  const pendingJournalActions: FieldJournalActionDetail[] = [];
  const MAX_PENDING_JOURNAL_ACTIONS = 16;

  function emitJournalAction(detail: FieldJournalActionDetail): void {
    if (!doc) return;
    if (!lazyJournalHandle && pendingJournalActions.length < MAX_PENDING_JOURNAL_ACTIONS) {
      pendingJournalActions.push(detail);
    }
    deps.dispatchDocEvent(FIELD_JOURNAL_ACTION_EVENT, detail);
  }

  function dispatchOpenJournalEvent(): boolean {
    if (!doc) return false;
    try {
      if (typeof CustomEvent === 'function') {
        const ev = new CustomEvent('arcward:open-field-journal', { cancelable: true });
        const result = doc.dispatchEvent(ev);
        return ev.defaultPrevented === true || result === false;
      }
      doc.dispatchEvent({ type: 'arcward:open-field-journal' } as unknown as Event);
    } catch {
      // Isolate DOM listener failures.
    }
    return false;
  }

  function openJournalWithLazyFallback(): void {
    if (stopped || !doc) return;
    if (dispatchOpenJournalEvent()) {
      pendingJournalActions.length = 0;
      return;
    }
    if (lazyJournalHandle || lazyJournalLoading || !app?.spec) return;
    lazyJournalLoading = true;
    void import('../journal/boot.ts')
      .then(({ attachFieldJournal }) => {
        lazyJournalLoading = false;
        if (stopped || lazyJournalHandle || !app?.spec) return;
        lazyJournalHandle = attachFieldJournal(app, { showTrigger: false, doc, win });
        if (pendingJournalActions.length > 0) {
          for (const detail of pendingJournalActions.splice(0)) {
            deps.dispatchDocEvent(FIELD_JOURNAL_ACTION_EVENT, detail);
          }
        }
        dispatchOpenJournalEvent();
      })
      .catch(() => {
        lazyJournalLoading = false;
      });
  }

  function canSetWaypoint(): boolean {
    return (
      !isLoreSubflagOptedOut(app.flags, 'waypoints') &&
      !isLoreSubflagOptedOut(app.address?.flags, 'waypoints')
    );
  }

  function emitBusEvent(type: string, detail: unknown): void {
    if (doc) deps.dispatchDocEvent(type, detail);
    if (win && typeof (win as unknown as EventTarget).dispatchEvent === 'function') {
      try {
        if (typeof CustomEvent === 'function') {
          win.dispatchEvent(new CustomEvent(type, { detail }));
        } else {
          win.dispatchEvent({ type, detail } as unknown as Event);
        }
      } catch {
        // Isolate listener failures.
      }
    }
  }

  function emitClueState(phase: LoreJourneyClueEventDetail['phase'], overrideKey?: string): void {
    const progress = deps.getProgress();
    const clue = progress.journeyClue ?? offeredClue;
    const key = overrideKey ?? deps.getCurrentKey();
    const detail: LoreJourneyClueEventDetail = clue
      ? { active: true, phase, ringKey: key, clue }
      : { active: false, phase, ringKey: key };
    emitBusEvent(LORE_JOURNEY_CLUE_EVENT, detail);
  }

  const clueUi = mountLoreClueUi(doc, {
    onNoteInJournal: () => {
      recordCurrentClue();
    },
    onOpenJournal: () => {
      openJournalWithLazyFallback();
    },
    onSetWaypoint: () => {
      const recorded = recordCurrentClue();
      const active = deps.getProgress().journeyClue ?? offeredClue;
      if (!active || !recorded) return;
      emitBusEvent(LORE_SET_WAYPOINT_EVENT, {
        ringKey: deps.getCurrentKey(),
        clue: active,
      });
    },
    onNextLead: () => {
      maybeResolveAndOfferClue('lore:next-lead', deps.currentViewPos(), true);
    },
    onOpenDecoder: () => {
      clueUi.hide();
      deps.openDecoderDialog();
    },
    onDismiss: () => {
      clueUi.hide();
    },
  });

  const expedition = createLoreExpeditionBridge({
    ...deps,
    onOpenJournal: () => openJournalWithLazyFallback(),
    hideOtherCards: () => clueUi.hide(),
  });

  function renderClue(clue: LoreJourneyClueSummary, canWaypoint: boolean): void {
    expedition.hideCard();
    clueUi.render(clue, canWaypoint);
  }

  function recordVisitedLocation(pos: RingPos, siteId?: string): void {
    const spec = deps.getSpec();
    if (!spec) return;
    const C = spec.circumferenceM;
    const prev = deps.getProgress();
    const existingPositions = prev.visitedTargets ?? [];
    const existingIds = prev.visitedTargetIds ?? [];
    const alreadyPos = existingPositions.some(
      (vp) => journeyDistanceM(vp, pos, C) <= LORE_CLUE_ARRIVAL_RANGE_M,
    );
    const alreadyId = siteId ? existingIds.includes(siteId) : false;
    if (alreadyPos && (!siteId || alreadyId)) return;
    const nextPositions = alreadyPos
      ? existingPositions
      : [...existingPositions, { ...pos }].slice(-MAX_LORE_VISITED_TARGETS);
    const nextIds =
      siteId && !alreadyId
        ? [...existingIds, siteId].slice(-MAX_LORE_VISITED_TARGETS)
        : existingIds;
    deps.setProgress({
      ...prev,
      visitedTargets: nextPositions,
      visitedTargetIds: nextIds,
    });
    deps.persistProgress();
  }

  function markJourneyDiscovered(clue: LoreJourneyClueSummary): void {
    if (clue.status === 'discovered') return;
    const discovered: LoreJourneyClueRecord = {
      ...clue,
      status: 'discovered',
    };
    const prev = deps.getProgress();
    deps.setProgress({ ...prev, journeyClue: discovered });
    recordVisitedLocation(discovered.targetPos, discovered.targetSiteId);
    offeredClue = discovered;
    emitBusEvent(LORE_CLUE_DISCOVERED_EVENT, {
      clueId: discovered.clueId,
      targetLabel: discovered.targetLabel,
      targetKind: discovered.targetKind,
      ringKey: deps.getCurrentKey(),
      pos: discovered.targetPos,
    });
    if (doc) {
      const detail: FieldJournalActionDetail = {
        action: 'log-entry',
        kind: 'landmark',
        tags: ['builder-ruin', 'glyph-sighting'],
        glyph: offeredGlyph ?? 'foundation',
        pinned: true,
      };
      emitJournalAction(detail);
    }
    emitClueState('discovered');
    deps.onCompassStateChange?.();
    if (!deps.isCleanView()) {
      deps.hideWhisperPill();
      renderClue(discovered, false);
    }
  }

  function checkClueArrival(pos: RingPos): void {
    const spec = deps.getSpec();
    if (stopped || !spec || !deps.getCtx()) return;
    expedition.checkArrival(pos);
    const C = spec.circumferenceM;
    const activeClue = deps.getProgress().journeyClue ?? offeredClue;
    if (activeClue && activeClue.status === 'active') {
      if (journeyDistanceM(pos, activeClue.targetPos, C) <= LORE_CLUE_ARRIVAL_RANGE_M) {
        markJourneyDiscovered(activeClue);
        return;
      }
    }
    const localInscriptions = deps.getLocalInscriptions();
    for (let i = 0; i < localInscriptions.length; i++) {
      const ins = localInscriptions[i];
      if (!ins) continue;
      if (journeyDistanceM(pos, ins.pos, C) <= LORE_CLUE_ARRIVAL_RANGE_M) {
        recordVisitedLocation(ins.pos, ins.siteId);
      }
    }
  }

  function maybeResolveAndOfferClue(
    anchorSiteId: string,
    anchorPos: RingPos,
    showCard: boolean,
    prepared?: StudyResult | null,
  ): LoreJourneyClueSummary | null {
    const gen = ringGeneration;
    const spec = deps.getSpec();
    const ctx = deps.getCtx();
    const history = deps.getHistory();
    const currentKey = deps.getCurrentKey();
    if (stopped || !spec || !ctx || !history || gen !== ringGeneration) return null;
    const engaged = !anchorSiteId.startsWith('first-light:');
    const background =
      engaged &&
      anchorSiteId !== 'lore:next-lead' &&
      prepared === undefined &&
      typeof Worker !== 'undefined';
    const planRegion = background && expedition.needsPlan();
    if (engaged && !background) expedition.onLoreEngaged(anchorPos, prepared?.expedition);

    const progress = deps.getProgress();
    const discoveredClue =
      progress.journeyClue?.status === 'discovered' ? progress.journeyClue : null;
    const isNextLeadAction = anchorSiteId === 'lore:next-lead';
    const advancingFromDiscovered =
      discoveredClue !== null &&
      (isNextLeadAction ||
        (anchorSiteId !== discoveredClue.targetSiteId &&
          anchorSiteId !== discoveredClue.anchorSiteId &&
          journeyDistanceM(anchorPos, discoveredClue.targetPos, spec.circumferenceM) >
            LORE_CLUE_ARRIVAL_RANGE_M));
    const findClue = advancingFromDiscovered || !(progress.journeyClue || offeredClue);
    if (!planRegion && progress.journeyClue && !advancingFromDiscovered) {
      if (showCard && !deps.isCleanView()) {
        deps.hideWhisperPill();
        renderClue(progress.journeyClue, canSetWaypoint());
      }
      emitClueState(progress.journeyClue.status);
      return progress.journeyClue;
    }
    if (
      !planRegion &&
      offeredClue &&
      offeredClue.ringKey === currentKey &&
      !advancingFromDiscovered
    ) {
      if (showCard && !deps.isCleanView()) {
        deps.hideWhisperPill();
        renderClue(offeredClue, canSetWaypoint());
      }
      return offeredClue;
    }

    const excludeSiteIds = new Set<string>(progress.visitedTargetIds ?? []);
    if (discoveredClue?.targetSiteId) excludeSiteIds.add(discoveredClue.targetSiteId);
    const visitedPositions =
      discoveredClue &&
      !(progress.visitedTargets ?? []).some(
        (vp) =>
          journeyDistanceM(vp, discoveredClue.targetPos, spec.circumferenceM) <=
          LORE_CLUE_ARRIVAL_RANGE_M,
      )
        ? [...(progress.visitedTargets ?? []), discoveredClue.targetPos]
        : progress.visitedTargets;

    const input = {
      spec,
      history,
      anchorSiteId,
      anchorPos,
      primaryTargetPos: advancingFromDiscovered ? null : firstLightTargetPos,
      decodedSet: deps.getDecodedSet(),
      visitedPositions,
      excludeSiteIds,
      addressBase: app.address,
      ringLabel: deps.getCurrentLabel(),
    };
    if (background) {
      cancelStudy?.();
      const finish = (result: StudyResult | null) => {
        cancelStudy = null;
        if (stopped || gen !== ringGeneration) return;
        if (progress.journeyClue !== deps.getProgress().journeyClue) return;
        // Re-read live progress and any offer made while the worker was running.
        maybeResolveAndOfferClue(anchorSiteId, anchorPos, showCard, result);
      };
      cancelStudy = startStudySearch({ ...input, findClue, planRegion }, finish);
      if (!cancelStudy) finish(null);
      return null;
    }
    const resolved = prepared ? prepared.clue : resolveReachableJourneyClue({ ...input, ctx });
    if (gen !== ringGeneration || stopped) return null;
    if (!resolved) {
      if (advancingFromDiscovered && isNextLeadAction) {
        const { journeyClue: _done, ...restProgress } = progress;
        deps.setProgress(restProgress);
        deps.persistProgress();
        offeredClue = null;
        clueUi.hide();
        emitClueState('offered');
        deps.onCompassStateChange?.();
        if (!deps.isCleanView()) {
          deps.showWhisper('No nearby Builder leads — follow the horizon cues.');
        }
        return null;
      }
      if (advancingFromDiscovered) return discoveredClue;
      offeredClue = null;
      emitClueState('offered');
      deps.onCompassStateChange?.();
      return null;
    }
    if (advancingFromDiscovered) {
      const { journeyClue: _done, ...restProgress } = progress;
      deps.setProgress(restProgress);
      deps.persistProgress();
    }

    const nextSummary: LoreJourneyClueSummary = {
      clueId: resolved.clueId,
      ringKey: resolved.ringKey,
      anchorSiteId: resolved.anchorSiteId,
      targetSiteId: resolved.targetSiteId,
      targetKind: resolved.targetKind,
      targetLabel: resolved.targetLabel,
      targetPos: resolved.targetPos,
      anchorPos: resolved.anchorPos,
      bearing: resolved.bearing,
      distanceM: resolved.distanceM,
      clueText: resolved.clueText,
      historyFact: resolved.historyFact,
      returnHref: resolved.returnHref,
      status: 'active',
      journalRecorded: false,
    };
    offeredClue = nextSummary;
    offeredGlyph = resolved.journalGlyph;
    offeredTags = resolved.journalTags;
    emitClueState('offered');
    deps.onCompassStateChange?.();
    if (showCard && !deps.isCleanView()) {
      renderClue(nextSummary, canSetWaypoint());
    }
    return nextSummary;
  }

  function recordCurrentClue(): boolean {
    const spec = deps.getSpec();
    if (stopped || !spec) return false;
    const progress = deps.getProgress();
    const candidate = progress.journeyClue ?? offeredClue;
    if (!candidate) return false;
    if (progress.journeyClue?.clueId === candidate.clueId && progress.journeyClue.journalRecorded) {
      if (!deps.isCleanView()) {
        deps.hideWhisperPill();
        renderClue(progress.journeyClue, canSetWaypoint());
      }
      return true;
    }
    const saved: LoreJourneyClueRecord = { ...candidate, journalRecorded: true };
    deps.setProgress({ ...progress, journeyClue: saved });
    offeredClue = saved;
    deps.persistProgress();
    if (doc) {
      const journalAction: FieldJournalActionDetail = {
        action: 'log-entry',
        kind: 'landmark',
        tags: offeredTags.length > 0 ? offeredTags : ['builder-ruin', 'glyph-sighting'],
        glyph: offeredGlyph ?? 'foundation',
        pinned: true,
      };
      emitJournalAction(journalAction);
    }
    emitBusEvent(LORE_CLUE_RECORDED_EVENT, {
      clueId: saved.clueId,
      targetLabel: saved.targetLabel,
      targetKind: saved.targetKind,
      clueText: saved.clueText,
      returnHref: saved.returnHref,
      ringKey: deps.getCurrentKey(),
    });
    safeCall(() => obs.event('lore.journey_clue.recorded', { targetKind: saved.targetKind }));
    emitClueState(saved.status);
    if (!deps.isCleanView()) {
      deps.hideWhisperPill();
      renderClue(saved, canSetWaypoint());
    }
    return true;
  }

  return {
    onHydrateBegin() {
      cancelStudy?.();
      cancelStudy = null;
      ringGeneration += 1;
      offeredClue = null;
      offeredGlyph = null;
      offeredTags = [];
      firstLightTargetPos = null;
      clueUi.hide();
      expedition.onHydrate();
    },
    onHydrateReady(storedClue) {
      emitClueState(storedClue ? storedClue.status : 'offered');
    },
    checkClueArrival,
    maybeResolveAndOfferClue,
    recordCurrentClue,
    onFirstLightNext(ev) {
      if (stopped || !deps.getSpec()) return;
      const detail = (
        ev as CustomEvent<{
          ringKey?: string;
          pos?: RingPos;
          target?: { pos?: RingPos } | null;
        }> | null
      )?.detail;
      if (!detail) return;
      if (
        typeof detail.ringKey === 'string' &&
        detail.ringKey &&
        detail.ringKey !== deps.getCurrentKey()
      ) {
        return;
      }
      const anchorPos =
        detail.target?.pos ?? (detail.pos ? deps.sanitizePos(detail.pos) : deps.currentViewPos());
      firstLightTargetPos = detail.target?.pos ? deps.sanitizePos(detail.target.pos) : null;
      const clue = maybeResolveAndOfferClue('first-light:arrival', anchorPos, false);
      if (clue && clue.status === 'active') {
        deps.onCompassClueRegistered?.(clue);
      }
    },
    onFirstLightDismissSeed(ev) {
      if (stopped || !deps.getSpec()) return;
      const detail = (ev as CustomEvent<{ ringKey?: string; pos?: RingPos }> | null)?.detail;
      if (!detail) return;
      if (
        typeof detail.ringKey === 'string' &&
        detail.ringKey &&
        detail.ringKey !== deps.getCurrentKey()
      ) {
        return;
      }
      if (deps.getProgress().journeyClue || offeredClue) return;
      const anchorPos = detail.pos ? deps.sanitizePos(detail.pos) : deps.currentViewPos();
      maybeResolveAndOfferClue('first-light:dismiss', anchorPos, false);
    },
    onOpenJourneyClue() {
      if (stopped || !deps.getSpec() || deps.isCleanView()) return;
      const existing = deps.getProgress().journeyClue ?? offeredClue;
      if (existing) {
        deps.hideWhisperPill();
        renderClue(existing, canSetWaypoint());
        return;
      }
      maybeResolveAndOfferClue('first-light:reopen', deps.currentViewPos(), true);
    },
    hideCard() {
      clueUi.hide();
    },
    getJourneyClue() {
      return deps.getProgress().journeyClue ?? offeredClue;
    },
    stop(emitClearForKey) {
      if (stopped) return;
      stopped = true;
      cancelStudy?.();
      cancelStudy = null;
      ringGeneration += 1;
      clueUi.remove();
      expedition.stop();
      safeCall(() => lazyJournalHandle?.stop());
      lazyJournalHandle = null;
      pendingJournalActions.length = 0;
      offeredClue = null;
      firstLightTargetPos = null;
      emitBusEvent(LORE_JOURNEY_CLUE_EVENT, {
        active: false,
        phase: 'offered',
        ringKey: emitClearForKey,
      });
    },
  };
}
