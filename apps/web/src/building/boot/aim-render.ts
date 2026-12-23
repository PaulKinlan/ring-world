import type { RingPos } from '@arcward/core';
import type { App } from '../../app.ts';
import { verifiedSharedAuthor } from '../../shared-edits/player-tools.ts';
import { sharedMainRingContext } from '../../shared-ring-context.ts';
import {
  type BuildAim,
  type BuildAimView,
  buildAimLabel,
  buildPreviewMode,
  partIndexAtAim,
  resolveBuildAim,
  showsBuildPreview,
} from '../aim.ts';
import type { BuildingAudioBridge } from '../audio.ts';
import { resolveBuildingBiomeMaterialHint } from '../biome-hints.ts';
import {
  BUILDING_ENCLOSURE_EVENT,
  classifyBuildingOptionBStrip,
  computeEnclosedShelter,
  evaluateBuildingEnclosure,
  validateBuildingPlacement,
} from '../enclosure.ts';
import {
  BUILDING_HUD_EVENT,
  BUILDING_MAX_PARTS,
  BUILDING_PART_KIND_ID,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_RENDER_EVENT,
  type BuildingHudDetail,
  type BuildingPartInstanceBuffer,
  type BuildingStateSnapshot,
} from '../types.ts';
import {
  type AttachBuildingOptions,
  type BuildingBridgeState,
  type BuildingBridgeUiRefs,
  DEG_TO_RAD,
  emitEvent,
  isFinitePos,
  isReducedMotionPreferred,
  safeObsEvent,
  snapBuildingPos,
} from './helpers.ts';
import {
  BUILD_PLACED_FLASH_MS,
  BUILD_PLACED_PULSE_MS,
  syncBuildingHintStrip,
  syncBuildingReticle,
} from './ui.ts';

interface BuildingAimRenderContext {
  readonly app: App;
  readonly opts: AttachBuildingOptions;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly audioBridge: BuildingAudioBridge;
  readonly state: BuildingBridgeState;
  readonly ui: BuildingBridgeUiRefs;
  readonly onPresetClick: () => void;
  readonly onUndoClick: () => void;
}

export interface BuildingAimRenderHelpers {
  packNow(): BuildingPartInstanceBuffer;
  computeAim(): BuildAim;
  clearPlacedPulse(): void;
  triggerPlacedPulse(partId: number): void;
  sendRender(): void;
  refreshAim(force?: boolean): void;
  flashPlaced(text: string): void;
  aimedIndex(aim: BuildAim): number;
  freshAimedIndex(): number;
  buildState(): BuildingStateSnapshot;
  buildHudDetail(livePos?: RingPos): BuildingHudDetail;
  readLivePosAndYaw(): { pos: RingPos | undefined; yawRad: number };
  recomputeAndPublish(emitRender?: boolean): void;
}

export function createBuildingAimRenderHelpers(
  ctx: BuildingAimRenderContext,
): BuildingAimRenderHelpers {
  const { app, opts, doc, win, audioBridge, state, ui, onPresetClick, onUndoClick } = ctx;

  function packNow(): BuildingPartInstanceBuffer {
    // Keep hand placements first; worker IDs are independent of the stored part IDs.
    const manual = state.parts.length;
    const count = Math.min(BUILDING_MAX_PARTS, manual + state.sidekickParts.length);
    state.buffer.count = count;
    if (state.renderSender && state.sharedSync) {
      state.packedViewer = verifiedSharedAuthor(doc, state.currentKey);
      state.sharedSync.packOwnership(state.ownership, state.packedViewer);
    }
    const encFlag = state.shelter.sheltered ? 1 : 0;
    for (let i = 0; i < count; i++) {
      const rec = i < manual ? state.parts[i] : state.sidekickParts[i - manual];
      if (!rec) continue;
      state.buffer.ts0[i] = rec.pos.ts0;
      state.buffer.s[i] = rec.pos.s;
      state.buffer.u[i] = rec.pos.u;
      state.buffer.h[i] = rec.pos.h;
      state.buffer.yawRad[i] = rec.yawRad;
      if (state.buffer.mat) state.buffer.mat[i] = rec.mat ?? 0;
      state.buffer.partKindId[i] = BUILDING_PART_KIND_ID[rec.kind];
      state.buffer.scaleX[i] = rec.scaleX;
      state.buffer.scaleY[i] = rec.scaleY;
      state.buffer.scaleZ[i] = rec.scaleZ;
      state.buffer.enclosed[i] = i < manual ? encFlag : Number(rec.enclosed);
      if (i >= manual) state.ownership[i] = 1;
      state.buffer.patina[i] = rec.patina;
      state.buffer.seed[i] = rec.seed;
      state.previewBuffer[i] =
        i < manual && rec.id === state.pulsedPartId
          ? BUILDING_PREVIEW_PLACED
          : BUILDING_PREVIEW_NONE;
    }
    return state.buffer;
  }

  function readAimView(): BuildAimView | null {
    let view:
      | ReturnType<NonNullable<typeof app.readCurrentView>>
      | ReturnType<NonNullable<typeof app.readLiveView>>
      | null
      | undefined;
    try {
      view = app.readCurrentView?.() ?? app.readLiveView?.();
    } catch {
      view = null;
    }
    const yaw = view?.look?.[0];
    const pitch = view?.look?.[1];
    if (!view || !isFinitePos(view.pos) || typeof yaw !== 'number' || typeof pitch !== 'number') {
      return null;
    }
    return { pos: view.pos, yaw, pitch };
  }

  function computeAim(): BuildAim {
    const spec = state.currentSpec;
    let ringCtx: ReturnType<typeof sharedMainRingContext> | null = null;
    if (spec) {
      try {
        ringCtx = sharedMainRingContext(spec);
      } catch {
        ringCtx = null;
      }
    }
    return resolveBuildAim({
      ctx: ringCtx,
      spec,
      view: readAimView(),
      parts: state.parts,
      kind: state.selectedPart,
      yawRad: state.yawDeg * DEG_TO_RAD,
      maxParts: BUILDING_MAX_PARTS,
      snap: (pos) => (spec ? snapBuildingPos(pos, spec, state.snapEnabled) : pos),
    });
  }

  function buildState(): BuildingStateSnapshot {
    return {
      active: Boolean(state.currentSpec),
      ringKey: state.currentKey,
      count: state.buffer.count,
      enclosedShelter: state.shelter,
      parts: state.buffer,
    };
  }

  /**
   * What the renderer draws: the placed parts, plus one translucent green/red ghost preview part
   * at the aim target while Build is open and ground is in reach (#4832, #4839). The preview is
   * never stored or counted.
   */
  function buildRenderSnapshot(): BuildingStateSnapshot {
    const baseState = buildState();
    const n = state.buffer.count;
    if (!state.panelOpen || !showsBuildPreview(state.lastAim) || n >= BUILDING_MAX_PARTS) {
      return {
        ...baseState,
        parts: { ...state.buffer, preview: state.previewBuffer } as BuildingPartInstanceBuffer,
      };
    }
    const kindId = BUILDING_PART_KIND_ID[state.selectedPart];
    state.buffer.ts0[n] = state.lastAim.pos.ts0;
    state.buffer.s[n] = state.lastAim.pos.s;
    state.buffer.u[n] = state.lastAim.pos.u;
    state.buffer.h[n] = state.lastAim.pos.h;
    state.buffer.yawRad[n] = state.yawDeg * DEG_TO_RAD;
    if (state.buffer.mat)
      state.buffer.mat[n] = (state.held ? state.held.rec.mat : state.selectedMat) ?? 0;
    state.buffer.partKindId[n] = kindId;
    state.buffer.scaleX[n] = 1;
    state.buffer.scaleY[n] = 1;
    state.buffer.scaleZ[n] = 1;
    state.buffer.enclosed[n] = 0;
    state.buffer.patina[n] = 0;
    state.buffer.seed[n] = 1;
    state.previewBuffer[n] = buildPreviewMode(state.lastAim);
    // A held part can belong to somebody else. Only fresh previews are ours.
    state.ownership[n] = state.held ? 0 : 1;
    return {
      ...baseState,
      count: n + 1,
      parts: {
        ...state.buffer,
        count: n + 1,
        preview: state.previewBuffer,
      } as BuildingPartInstanceBuffer,
    };
  }

  function clearPlacedPulse(): void {
    if (state.pulseTimer !== null) {
      clearTimeout(state.pulseTimer);
      state.pulseTimer = null;
    }
    state.pulsedPartId = 0;
  }

  function sendRender(): void {
    if (!state.renderSender) return;
    state.renderSender.send(
      state.currentSpec ? buildRenderSnapshot() : null,
      isReducedMotionPreferred(win),
      state.ownership,
    );
  }

  function triggerPlacedPulse(partId: number): void {
    clearPlacedPulse();
    if (state.stopped || partId <= 0) return;
    state.pulsedPartId = partId;
    state.pulseTimer = setTimeout(() => {
      state.pulseTimer = null;
      if (state.stopped) return;
      state.pulsedPartId = 0;
      packNow();
      sendRender();
    }, BUILD_PLACED_PULSE_MS);
  }

  /** The placed part in the aimed cell; none while Build is closed or a part is held. */
  function aimedIndex(aim: BuildAim): number {
    if (!state.panelOpen || state.held || !state.currentSpec) return -1;
    return partIndexAtAim(state.parts, aim.pos, state.currentSpec.circumferenceM);
  }

  function freshAimedIndex(): number {
    if (state.stopped || !state.panelOpen || state.held) return -1;
    state.lastAim = computeAim();
    return aimedIndex(state.lastAim);
  }

  /** Recomputes the aim; re-sends the preview only when the target or the part changed. */
  function refreshAim(force = false): void {
    if (state.stopped) return;
    state.lastAim = state.panelOpen
      ? computeAim()
      : { state: 'unknown', pos: null, distM: null, ahead: false };
    const p = state.lastAim.pos;
    const key = state.panelOpen
      ? `${state.lastAim.state}|${p ? `${p.ts0}:${p.s}:${p.u}:${p.h}` : '-'}|${state.selectedPart}|${state.selectedMat}|${state.yawDeg}|${state.parts.length}`
      : 'closed';
    const changed = key !== state.lastAimKey;
    state.lastAimKey = key;
    if (changed || force) sendRender();
    syncBuildingReticle(state, ui, aimedIndex(state.lastAim));
  }

  function flashPlaced(text: string): void {
    state.flashText = text;
    if (state.flashTimer !== null) clearTimeout(state.flashTimer);
    state.flashTimer = setTimeout(() => {
      state.flashTimer = null;
      state.flashText = '';
      syncBuildingReticle(state, ui, aimedIndex(state.lastAim));
    }, BUILD_PLACED_FLASH_MS);
    syncBuildingReticle(state, ui, aimedIndex(state.lastAim));
  }

  function buildHudDetail(livePos?: RingPos): BuildingHudDetail {
    const candidatePos =
      livePos && state.currentSpec
        ? snapBuildingPos(livePos, state.currentSpec, state.snapEnabled)
        : livePos;
    const rawValidation = validateBuildingPlacement(
      state.currentSpec,
      livePos,
      state.parts.length,
      BUILDING_MAX_PARTS,
    );
    const validation =
      rawValidation.valid && candidatePos
        ? validateBuildingPlacement(
            state.currentSpec,
            candidatePos,
            state.parts.length,
            BUILDING_MAX_PARTS,
          )
        : rawValidation;
    const aimKnown = state.panelOpen && state.lastAim.state !== 'unknown';
    return {
      active: Boolean(state.currentSpec) && state.choices.length > 0,
      visible: state.panelOpen,
      selectedPart: state.selectedPart,
      selectedMat: state.held ? state.held.rec.mat : state.selectedMat,
      unlockedKinds: [...state.choices],
      yawDeg: state.yawDeg,
      snapEnabled: state.snapEnabled,
      count: state.parts.length,
      maxParts: BUILDING_MAX_PARTS,
      validPlacement: aimKnown ? state.lastAim.state === 'ok' : validation.valid,
      placementReason:
        aimKnown && state.lastAim.state !== 'ok'
          ? buildAimLabel(state.lastAim, state.selectedPart)
          : validation.reason,
      enclosedShelter: {
        sheltered: state.shelter.sheltered,
        wallCount: state.shelter.wallCount,
        roofCount: state.shelter.roofCount,
        radiusM: state.shelter.radiusM,
      },
      statusMessage: state.statusMessage,
    };
  }

  function readLivePosAndYaw(): { pos: RingPos | undefined; yawRad: number } {
    let view:
      | ReturnType<NonNullable<typeof app.readCurrentView>>
      | ReturnType<NonNullable<typeof app.readLiveView>>
      | null
      | undefined;
    try {
      view = app.readCurrentView?.() ?? app.readLiveView?.();
    } catch {
      view = null;
    }
    const rawYaw = view?.look?.[0];
    return {
      pos: isFinitePos(view?.pos) ? view.pos : undefined,
      yawRad: typeof rawYaw === 'number' && Number.isFinite(rawYaw) ? rawYaw : 0,
    };
  }

  function recomputeAndPublish(emitRender = true): void {
    const C = state.currentSpec?.circumferenceM ?? 1;
    state.shelter = computeEnclosedShelter(state.parts, C);
    if (state.shelter.sheltered && !state.wasSheltered) {
      safeObsEvent('building.shelter.enclosed', {
        walls: state.shelter.wallCount,
        roofs: state.shelter.roofCount,
      });
    }
    state.wasSheltered = state.shelter.sheltered;
    packNow();

    const { pos } = readLivePosAndYaw();
    state.lastBiomeHint = resolveBuildingBiomeMaterialHint(state.currentSpec);
    state.lastStripInfo = classifyBuildingOptionBStrip(state.currentSpec, pos);
    state.lastEnclosure = evaluateBuildingEnclosure(
      state.parts,
      state.shelter,
      state.currentSpec,
      state.currentKey,
      pos,
      !state.stopped,
    );
    try {
      audioBridge.sync(state.parts, state.shelter, state.currentSpec, pos);
    } catch {
      // Ignore isolated audio sync errors.
    }

    const hud = buildHudDetail(pos);
    state.lastHud = hud;
    if (emitRender) {
      const renderSnapshot = state.currentSpec ? buildState() : null;
      try {
        opts.onRenderSync?.(renderSnapshot);
      } catch {
        // Ignore isolated render listener errors.
      }
      sendRender();
      if (doc && renderSnapshot) {
        emitEvent(doc, BUILDING_RENDER_EVENT, renderSnapshot);
      }
    }
    if (doc) {
      emitEvent(doc, BUILDING_HUD_EVENT, hud);
      emitEvent(doc, BUILDING_ENCLOSURE_EVENT, state.lastEnclosure);
    }
    syncBuildingHintStrip(state, ui, doc, onPresetClick, onUndoClick);
  }

  return {
    packNow,
    computeAim,
    clearPlacedPulse,
    triggerPlacedPulse,
    sendRender,
    refreshAim,
    flashPlaced,
    aimedIndex,
    freshAimedIndex,
    buildState,
    buildHudDetail,
    readLivePosAndYaw,
    recomputeAndPublish,
  };
}
