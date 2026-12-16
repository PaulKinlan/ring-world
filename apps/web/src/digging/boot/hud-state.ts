import type { RingSpec } from '@arcward/core';
import { getActiveDigVolume, getDiggingState, MAX_DIG_REACH_M, type World } from '@arcward/sim';
import type { RingContext } from '@arcward/worldgen';
import { resolveDigAimHit } from '../aim.ts';
import { resolveWebDigOptionBBandPairs, resolveWebDigStrataProfile } from '../excavation-bridge.ts';
import {
  DIG_MISS_LABEL,
  DIGGING_STATE_EVENT,
  type DigAimStatus,
  type DiggingControllerStats,
  type DigHudHandles,
  emitEvent,
  formatToolVerb,
} from './types.ts';

export function computeDigAimStatus(
  world: World,
  stopped: boolean,
  activeSpec: RingSpec | undefined,
  syncWorldView: () => void,
  getContext: (spec: RingSpec) => RingContext | null,
): DigAimStatus {
  const rt = getDiggingState(world);
  if (stopped || !activeSpec) {
    return {
      hit: false,
      distM: null,
      hitFoundation: false,
      state: 'miss',
      label: DIG_MISS_LABEL,
    };
  }
  syncWorldView();
  const ctx = getContext(activeSpec);
  if (!ctx) {
    return {
      hit: false,
      distM: null,
      hitFoundation: false,
      state: 'miss',
      label: DIG_MISS_LABEL,
    };
  }
  const activeVol = getActiveDigVolume(world);
  const { hit } = resolveDigAimHit(ctx, activeVol?.store ?? null, world.view, MAX_DIG_REACH_M);
  if (!hit.hit || !Number.isFinite(hit.distM)) {
    return {
      hit: false,
      distM: null,
      hitFoundation: false,
      state: 'miss',
      label: DIG_MISS_LABEL,
    };
  }
  if (hit.hitFoundation) {
    return {
      hit: true,
      distM: hit.distM,
      hitFoundation: true,
      state: 'foundation',
      label: `Bedrock ${hit.distM.toFixed(1)} m · Unbreakable foundation`,
    };
  }
  const verb = formatToolVerb(rt.tool.kind);
  return {
    hit: true,
    distM: hit.distM,
    hitFoundation: false,
    state: 'hit',
    label: `Ground ${hit.distM.toFixed(1)} m · Q to ${verb} (${rt.tool.radiusM.toFixed(1)} m)`,
  };
}

export function updateDiggingReticle(
  handles: DigHudHandles | null,
  panelOpen: boolean,
  computeAimStatus: () => DigAimStatus,
): void {
  if (!handles) return;
  handles.reticleEl.hidden = !panelOpen;
  if (!panelOpen) return;
  const aim = computeAimStatus();
  handles.reticleEl.setAttribute('data-state', aim.state);
  if (handles.reticleLabelEl.textContent !== aim.label) {
    handles.reticleLabelEl.textContent = aim.label;
  }
}

export function refreshDiggingHudUi(
  handles: DigHudHandles | null,
  doc: Document | undefined,
  stats: DiggingControllerStats,
  activeSpec: RingSpec | undefined,
  lastMessage: string,
  computeAimStatus: () => DigAimStatus,
): void {
  if (handles) {
    handles.liveRegionEl.textContent = lastMessage;
    handles.hudRootEl.hidden = !stats.panelOpen;
    handles.hudKindEl.textContent = stats.tool.kind;
    handles.hudRadiusEl.textContent = `${stats.tool.radiusM.toFixed(1)} m`;
    handles.hudCountsEl.textContent = `${stats.editCount} edits · ${stats.editedChunkCount} chunks`;
    const profile = resolveWebDigStrataProfile(activeSpec);
    const pairs = resolveWebDigOptionBBandPairs(activeSpec);
    const guardSuffix = pairs > 0 ? ` · Option B ${pairs}L+${pairs}W Glass Guard` : '';
    handles.hudStrataEl.textContent = `Strata: ${profile.flavorLabel}${guardSuffix}`;
    handles.hudSeamBtn.setAttribute('aria-pressed', stats.seamOverlay ? 'true' : 'false');
    handles.hudSeamBtn.textContent = stats.seamOverlay ? 'Seam Grid: On' : 'Seam Grid: Off';
    handles.hudStatusEl.textContent = lastMessage || 'Ready (press Q to dig)';
    updateDiggingReticle(handles, stats.panelOpen, computeAimStatus);
  }
  if (doc) {
    emitEvent(doc, DIGGING_STATE_EVENT, stats);
  }
}
