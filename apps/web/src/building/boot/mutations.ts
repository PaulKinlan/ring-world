import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../../app.ts';
import { subscribeSharedRaf } from '../../shared/raf-loop.ts';
import {
  isSharedEditsBridgeActive,
  verifiedSharedAuthor,
} from '../../shared-edits/player-tools.ts';
import { buildAimLabel, buildPartLabel } from '../aim.ts';
import type { BuildingAudioBridge } from '../audio.ts';
import { resolveBuildingBiomeMaterialHint } from '../biome-hints.ts';
import { isBuildingPosOnOptionBWindow } from '../enclosure.ts';
import { BuildingSharedSync } from '../shared-sync.ts';
import type { BuildingStore } from '../store.ts';
import {
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  type BuildingPartKind,
  type BuildingPartRecord,
  isValidBuildingMaterial,
  normalizeBuildingYawDeg,
} from '../types.ts';
import type { BuildingAimRenderHelpers } from './aim-render.ts';
import {
  type AttachBuildingOptions,
  type BuildingBridgeState,
  type BuildingBridgeUiRefs,
  DEG_TO_RAD,
  formatPartShortName,
  hashPartSeed,
  isFinitePos,
  isValidBuildingPartKind,
  partSummary,
  REMOVE_MAX_RADIUS_M,
  safeObsEvent,
  snapBuildingPos,
} from './helpers.ts';
import { ensureBuildingReticle } from './ui.ts';

interface BuildingMutationsContext {
  readonly app: App;
  readonly opts: AttachBuildingOptions;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly store: BuildingStore;
  readonly audioBridge: BuildingAudioBridge;
  readonly state: BuildingBridgeState;
  readonly ui: BuildingBridgeUiRefs;
  readonly aimRender: BuildingAimRenderHelpers;
}

export interface BuildingMutationActions {
  loadForRing(spec: RingSpec | undefined): void;
  placePartAt(kind: BuildingPartKind, rawPos: RingPos, partYawDeg?: number, mat?: number): boolean;
  placeAtAim(): boolean;
  pickUpAimed(): boolean;
  cancelMove(): boolean;
  rotateAimed(): boolean;
  removeNearest(refPos: RingPos): boolean;
  removeAimed(): boolean;
  undoLastPart(): boolean;
  applyBiomePreset(): BuildingPartKind;
  cyclePart(delta: 1 | -1): void;
  setPanelOpen(open: boolean): void;
  refreshOwnership(force: boolean): void;
}

export function createBuildingMutationActions(
  ctx: BuildingMutationsContext,
): BuildingMutationActions {
  const { app, opts, doc, win, store, audioBridge, state, ui, aimRender } = ctx;

  function saveParts(): void {
    if (state.sharedSync?.active) return;
    try {
      store.save({ version: 1, ringKey: state.currentKey, parts: state.parts });
    } catch {
      // Continue live state even if storage quota is exceeded.
    }
  }

  function allocatePartId(): number {
    if (state.nextPartId < Number.MAX_SAFE_INTEGER) {
      return state.nextPartId++;
    }
    const used = new Set<number>();
    for (const p of state.parts) used.add(p.id);
    let id = 1;
    while (used.has(id)) id++;
    state.nextPartId = id + 1;
    return id;
  }

  const sharedSync = new BuildingSharedSync({
    doc,
    getSpec: () => state.currentSpec,
    getRingKey: () => state.currentKey,
    getParts: () => state.parts,
    allocatePartId,
    hashSeed: hashPartSeed,
    isWindowBlocked: isBuildingPosOnOptionBWindow,
    getHeldEntityId: () => state.held?.meta?.entityId ?? null,
    onPulseRemoved: (partId) => {
      if (partId === state.pulsedPartId) aimRender.clearPlacedPulse();
    },
    setStatusMessage: (msg) => {
      state.statusMessage = msg;
    },
    publish: () => {
      aimRender.recomputeAndPublish(true);
      if (state.panelOpen) aimRender.refreshAim(true);
    },
  });
  state.sharedSync = sharedSync;

  function loadForRing(spec: RingSpec | undefined): void {
    aimRender.clearPlacedPulse();
    state.currentSpec = spec;
    state.statusMessage = '';
    try {
      audioBridge.onRingSwap(spec);
    } catch {
      // Ignore isolated audio ring-swap errors.
    }
    if (!spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
      sharedSync.resetRing(false, '');
      state.currentSpec = undefined;
      state.currentKey = '';
      state.parts = [];
      state.nextPartId = 1;
      state.wasSheltered = false;
      aimRender.recomputeAndPublish(true);
      return;
    }
    state.currentKey = ringKey(spec);
    const sharedActive = isSharedEditsBridgeActive(app, opts);
    sharedSync.resetRing(sharedActive, state.currentKey);
    if (sharedActive) {
      state.parts = [];
      state.nextPartId = 1;
      state.wasSheltered = false;
      sharedSync.hydrateFromHost();
      aimRender.recomputeAndPublish(true);
      return;
    }
    let savedParts: readonly BuildingPartRecord[] = [];
    try {
      savedParts = store.load(state.currentKey).parts;
    } catch {
      savedParts = [];
    }
    state.parts = savedParts.filter((p) => !isBuildingPosOnOptionBWindow(spec, p.pos));
    let maxId = 0;
    for (const p of state.parts) {
      if (p.id > maxId && p.id < Number.MAX_SAFE_INTEGER) maxId = p.id;
    }
    state.nextPartId = maxId + 1;
    state.wasSheltered = false;
    aimRender.recomputeAndPublish(true);
  }

  /** Called after the held part has been placed again: remember the move for undo. */
  function finishMove(): void {
    if (!state.held) return;
    const placed = state.parts.at(-1);
    state.lastMove = placed
      ? {
          newId: placed.id,
          rec: state.held.rec,
          index: state.held.index,
          oldMeta: state.held.meta,
        }
      : null;
    if (state.held.meta)
      sharedSync.onLocalRemove(state.held.rec, state.currentSpec, state.held.meta);
    state.selectedPart = state.held.prevSelected;
    state.yawDeg = state.held.prevYawDeg;
    state.held = null;
    safeObsEvent('building.part.moved', { kind: placed?.kind, count: state.parts.length });
    aimRender.recomputeAndPublish(false);
  }

  function placePartAt(
    kind: BuildingPartKind,
    rawPos: RingPos,
    partYawDeg = state.yawDeg,
    mat?: number,
  ): boolean {
    if (
      state.stopped ||
      !state.currentSpec ||
      !isValidBuildingPartKind(kind) ||
      !state.choices.includes(kind) ||
      !isValidBuildingMaterial(kind, mat) ||
      (state.choices.length <= 5 &&
        mat !== undefined &&
        mat !== 0 &&
        mat !== state.held?.rec.mat) ||
      state.parts.length >= BUILDING_MAX_PARTS ||
      !isFinitePos(rawPos) ||
      !Number.isFinite(state.currentSpec.circumferenceM) ||
      state.currentSpec.circumferenceM <= 0
    ) {
      return false;
    }
    state.lastMove = null;
    const snapped = snapBuildingPos(rawPos, state.currentSpec, state.snapEnabled);
    if (isBuildingPosOnOptionBWindow(state.currentSpec, snapped)) {
      state.statusMessage =
        "Cannot build on O'Neill glass window strip — step onto a solid Land Strip.";
      aimRender.recomputeAndPublish(false);
      return false;
    }
    const normDeg = normalizeBuildingYawDeg(partYawDeg);
    const seq = allocatePartId();
    const kindId = BUILDING_PART_KIND_ID[kind];
    const rec: BuildingPartRecord = {
      id: seq,
      kind,
      kindId,
      ...(mat !== undefined ? { mat } : {}),
      pos: snapped,
      yawRad: normDeg * DEG_TO_RAD,
      scaleX: 1,
      scaleY: 1,
      scaleZ: 1,
      enclosed: false,
      patina: 0,
      seed: hashPartSeed(seq, kindId, snapped.ts0, snapped.u),
      createdTick: 0,
    };
    state.parts.push(rec);
    state.statusMessage = `Placed ${buildPartLabel(kind)}`;
    saveParts();
    sharedSync.onLocalPlace(rec, normDeg);
    safeObsEvent('building.part.placed', { kind, count: state.parts.length });
    aimRender.triggerPlacedPulse(rec.id);
    aimRender.recomputeAndPublish(true);
    const { pos, yawRad } = aimRender.readLivePosAndYaw();
    try {
      if (hasAudioCue(kind))
        audioBridge.onPlace(kind, snapped, state.shelter, state.currentSpec, pos, yawRad);
    } catch {
      // Ignore isolated audio placement cue errors.
    }
    return true;
  }

  /**
   * Place and B both come here: the part goes where the reticle is, or not at all with the
   * reason shown. When the aim cannot be worked out (no view direction, no terrain), it falls
   * back to the player's own position, as before #4832.
   */
  function placeAtAim(): boolean {
    if (state.stopped) return false;
    const aim = aimRender.computeAim();
    state.lastAim = aim;
    if (aim.state === 'unknown') {
      const { pos } = aimRender.readLivePosAndYaw();
      const placed = pos
        ? placePartAt(
            state.selectedPart,
            pos,
            state.yawDeg,
            state.held ? state.held.rec.mat : state.selectedMat,
          )
        : false;
      if (placed) finishMove();
      return placed;
    }
    if (aim.state !== 'ok' || !aim.pos) {
      state.statusMessage = buildAimLabel(aim, state.selectedPart);
      safeObsEvent('building.part.blocked', { kind: state.selectedPart, reason: aim.state });
      aimRender.recomputeAndPublish(false);
      aimRender.refreshAim();
      return false;
    }
    const kind = state.selectedPart;
    const moving = state.held !== null;
    const ok = placePartAt(
      kind,
      aim.pos,
      state.yawDeg,
      state.held ? state.held.rec.mat : state.selectedMat,
    );
    if (ok) {
      finishMove();
      const name = buildPartLabel(kind);
      aimRender.flashPlaced(
        `${name.charAt(0).toUpperCase()}${name.slice(1)} ${moving ? 'moved' : 'placed'} · Ctrl+Z to undo`,
      );
    }
    aimRender.refreshAim(true);
    return ok;
  }

  function removeIndex(index: number): boolean {
    state.lastMove = null;
    const [removed] = state.parts.splice(index, 1);
    if (!removed) return false;
    if (removed.id === state.pulsedPartId) aimRender.clearPlacedPulse();
    state.statusMessage = `Removed ${removed.kind}`;
    saveParts();
    sharedSync.onLocalRemove(removed, state.currentSpec);
    safeObsEvent('building.part.removed', { kind: removed.kind, count: state.parts.length });
    aimRender.recomputeAndPublish(true);
    const { pos, yawRad } = aimRender.readLivePosAndYaw();
    if (!state.currentSpec) return true;
    try {
      if (hasAudioCue(removed.kind))
        audioBridge.onRemove(
          removed.kind,
          removed.pos,
          state.shelter,
          state.currentSpec,
          pos,
          yawRad,
        );
    } catch {
      // Ignore isolated audio removal cue errors.
    }
    return true;
  }

  function removeNearest(refPos: RingPos): boolean {
    if (
      state.stopped ||
      !state.currentSpec ||
      state.parts.length === 0 ||
      !isFinitePos(refPos) ||
      !Number.isFinite(state.currentSpec.circumferenceM) ||
      state.currentSpec.circumferenceM <= 0
    ) {
      return false;
    }
    const C = state.currentSpec.circumferenceM;
    let bestIdx = -1;
    let bestDist = REMOVE_MAX_RADIUS_M;
    for (let i = 0; i < state.parts.length; i++) {
      const p = state.parts[i];
      if (!p) continue;
      const ds = deltaPosS(refPos, p.pos, C);
      const du = p.pos.u - refPos.u;
      const dh = p.pos.h - refPos.h;
      const d = Math.hypot(ds, du, dh);
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) {
      bestIdx = state.parts.length - 1;
    }
    return removeIndex(bestIdx);
  }

  function pickUpAimed(): boolean {
    const idx = aimRender.freshAimedIndex();
    if (idx < 0) return false;
    const target = state.parts[idx];
    if (!target || !state.choices.includes(target.kind)) return false;
    const [rec] = state.parts.splice(idx, 1);
    if (!rec) return false;
    if (rec.id === state.pulsedPartId) aimRender.clearPlacedPulse();
    const meta = sharedSync.takePartMeta(rec.id);
    state.held = {
      rec,
      index: idx,
      prevSelected: state.selectedPart,
      prevYawDeg: state.yawDeg,
      meta,
    };
    state.lastMove = null;
    const summary = partSummary(rec);
    state.selectedPart = summary.kind;
    state.yawDeg = summary.yawDeg;
    state.statusMessage = `Moving ${buildPartLabel(rec.kind)}`;
    saveParts();
    safeObsEvent('building.part.picked-up', { kind: rec.kind, count: state.parts.length });
    aimRender.recomputeAndPublish(true);
    aimRender.refreshAim(true);
    return true;
  }

  function cancelMove(): boolean {
    if (!state.held) return false;
    const { rec, index, prevSelected, prevYawDeg, meta } = state.held;
    state.held = null;
    state.parts.splice(Math.min(index, state.parts.length), 0, rec);
    sharedSync.restorePartMeta(rec.id, meta);
    state.selectedPart = prevSelected;
    state.yawDeg = prevYawDeg;
    state.statusMessage = `Put the ${buildPartLabel(rec.kind)} back`;
    saveParts();
    aimRender.recomputeAndPublish(true);
    if (!state.stopped) aimRender.refreshAim(true);
    return true;
  }

  function rotateAimed(): boolean {
    const idx = aimRender.freshAimedIndex();
    const rec = idx >= 0 ? state.parts[idx] : undefined;
    if (!rec) return false;
    const nextDeg = normalizeBuildingYawDeg(partSummary(rec).yawDeg + 90);
    const nextRec = { ...rec, yawRad: nextDeg * DEG_TO_RAD };
    state.parts[idx] = nextRec;
    state.lastMove = null;
    state.statusMessage = `Turned ${buildPartLabel(rec.kind)} to ${nextDeg}°`;
    saveParts();
    sharedSync.onLocalRotate(rec, nextRec, nextDeg);
    safeObsEvent('building.part.rotated', { kind: rec.kind, yawDeg: nextDeg });
    aimRender.recomputeAndPublish(true);
    aimRender.refreshAim(true);
    return true;
  }

  function removeAimed(): boolean {
    const idx = aimRender.freshAimedIndex();
    if (idx < 0) return false;
    const ok = removeIndex(idx);
    if (ok) aimRender.refreshAim(true);
    return ok;
  }

  function undoLastPart(): boolean {
    if (state.stopped || !state.currentSpec) return false;
    // A part being carried: undo puts it back. A finished move: undo takes it back.
    if (state.held) return cancelMove();
    if (state.lastMove && state.parts.at(-1)?.id === state.lastMove.newId) {
      const { rec, index } = state.lastMove;
      state.lastMove = null;
      const newRec = state.parts.pop();
      if (newRec) sharedSync.onLocalRemove(newRec, state.currentSpec);
      state.parts.splice(Math.min(index, state.parts.length), 0, rec);
      state.statusMessage = `Moved the ${buildPartLabel(rec.kind)} back`;
      saveParts();
      sharedSync.onLocalPlace(rec, partSummary(rec).yawDeg);
      safeObsEvent('building.part.moved', {
        kind: rec.kind,
        count: state.parts.length,
        undo: true,
      });
      aimRender.recomputeAndPublish(true);
      aimRender.refreshAim(true);
      return true;
    }
    state.lastMove = null;
    const undoIdx = sharedSync.findLastLocalPartIndex(state.parts);
    if (undoIdx < 0) return false;
    const [removed] = state.parts.splice(undoIdx, 1);
    if (!removed) return false;
    if (removed.id === state.pulsedPartId) aimRender.clearPlacedPulse();
    state.statusMessage = `Undid ${removed.kind}`;
    saveParts();
    sharedSync.onLocalRemove(removed, state.currentSpec);
    safeObsEvent('building.part.removed', {
      kind: removed.kind,
      count: state.parts.length,
      undo: true,
    });
    aimRender.recomputeAndPublish(true);
    const { pos, yawRad } = aimRender.readLivePosAndYaw();
    try {
      if (hasAudioCue(removed.kind))
        audioBridge.onRemove(
          removed.kind,
          removed.pos,
          state.shelter,
          state.currentSpec,
          pos,
          yawRad,
        );
    } catch {
      // Ignore isolated audio removal cue errors.
    }
    return true;
  }

  function applyBiomePreset(): BuildingPartKind {
    if (state.stopped) return state.selectedPart;
    state.lastBiomeHint = resolveBuildingBiomeMaterialHint(state.currentSpec);
    state.selectedPart = state.lastBiomeHint.recommendedPart;
    state.yawDeg = normalizeBuildingYawDeg(state.lastBiomeHint.recommendedYawDeg);
    state.statusMessage = `Applied ${state.lastBiomeHint.paletteName} (${formatPartShortName(state.selectedPart)})`;
    aimRender.recomputeAndPublish(false);
    if (state.panelOpen) aimRender.refreshAim();
    return state.selectedPart;
  }

  function cyclePart(delta: 1 | -1): void {
    if (!state.choices.length) return;
    const idx = state.choices.indexOf(state.selectedPart);
    const cur = Math.max(idx, 0);
    const nextIdx = (cur + delta + state.choices.length) % state.choices.length;
    const nextKind = state.choices[nextIdx] ?? 'stone-wall';
    state.selectedPart = nextKind;
    state.statusMessage = `Selected ${formatPartShortName(nextKind)}`;
    aimRender.recomputeAndPublish(false);
    if (state.panelOpen) aimRender.refreshAim();
  }

  function setPanelOpen(open: boolean): void {
    if (state.stopped || !state.choices.length) return;
    state.panelOpen = open;
    if (open) {
      ensureBuildingReticle(ui, doc);
      if (
        !state.aimRaf &&
        win &&
        typeof win.requestAnimationFrame === 'function' &&
        typeof win.cancelAnimationFrame === 'function'
      ) {
        state.aimRaf = subscribeSharedRaf(() => aimRender.refreshAim(), {
          win,
          doc,
          intervalMs: 50,
        });
      } else {
        state.aimRaf?.resume();
      }
    } else {
      // A part still in hand goes back where it was: closing Build never loses one.
      cancelMove();
      state.aimRaf?.pause();
      state.flashText = '';
    }
    aimRender.refreshAim(true);
    aimRender.recomputeAndPublish(false);
  }

  function refreshOwnership(force: boolean): void {
    if (state.stopped || !state.renderSender || !sharedSync.active || !state.parts.length) return;
    if (!force && state.packedViewer === verifiedSharedAuthor(doc, state.currentKey)) return;
    aimRender.packNow();
    aimRender.sendRender();
  }

  return {
    loadForRing,
    placePartAt,
    placeAtAim,
    pickUpAimed,
    cancelMove,
    rotateAimed,
    removeNearest,
    removeAimed,
    undoLastPart,
    applyBiomePreset,
    cyclePart,
    setPanelOpen,
    refreshOwnership,
  };
}

// #7301: don't announce a different part for new kinds without an audio cue.
function hasAudioCue(
  kind: BuildingPartKind,
): kind is Parameters<BuildingAudioBridge['onPlace']>[0] {
  return (
    kind === 'stone-wall' ||
    kind === 'roof-slate' ||
    kind === 'shelter-beacon' ||
    kind === 'timber-beam' ||
    kind === 'alloy-strut'
  );
}
