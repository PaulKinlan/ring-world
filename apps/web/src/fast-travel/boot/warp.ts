import { PROTOCOL_VERSION } from '@arcward/core';
import type { App } from '../../app.ts';
import {
  type ArrivalProfileId,
  applyArrivalProfile,
  computeSwoopPose,
  type FastTravelHistoryEntry,
  type FastTravelPose,
  guardOneillWarpTarget,
  type HeightSampler,
  type ParsedWarpImport,
  parseFastTravelImport,
  pushWarpHistory,
} from '../model.ts';
import type { FastTravelWarpOptions } from './types.ts';

interface WarpCoordinatorDeps {
  readonly app: App;
  readonly win: Window | undefined;
  readonly nowMs: () => number;
  readonly swoopDurationMs: number;
  readonly isStopped: () => boolean;
  readonly isReducedMotion: () => boolean;
  readonly readOriginPose: () => FastTravelPose;
  readonly getSampler: () => HeightSampler;
  readonly getArrivalProfile: () => ArrivalProfileId;
  readonly getHistory: () => readonly FastTravelHistoryEntry[];
  readonly setHistory: (next: readonly FastTravelHistoryEntry[]) => void;
  readonly getLastArrivalLabel: () => string;
  readonly setLastArrivalLabel: (label: string) => void;
  readonly setLastViewPose: (pose: FastTravelPose) => void;
  readonly renderHistory: () => void;
  readonly setOpen: (next: boolean) => void;
  readonly setStatus: (msg: string) => void;
  readonly getProgressEls: () => {
    readonly progressEl: HTMLDivElement | null;
    readonly progressTextEl: HTMLSpanElement | null;
    readonly importInput: HTMLInputElement | null;
  };
}

/** Coordinates swoop/instant warp animation, import parsing, and warp history jumps. */
export function createFastTravelWarpCoordinator(deps: WarpCoordinatorDeps) {
  let swooping = false;
  let swoopRafId: number | null = null;

  const cancelWarp = (): void => {
    if (swoopRafId !== null && deps.win && typeof deps.win.cancelAnimationFrame === 'function') {
      deps.win.cancelAnimationFrame(swoopRafId);
    }
    swoopRafId = null;
    if (swooping) {
      swooping = false;
      const { progressEl } = deps.getProgressEls();
      if (progressEl) progressEl.hidden = true;
      deps.setStatus('Warp cancelled.');
    }
  };

  const applySimPose = (pose: FastTravelPose, setFinalMode: boolean): void => {
    if (deps.isStopped()) return;
    if (setFinalMode) {
      deps.app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: pose.mode });
    }
    deps.app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: pose.pos,
      look: [pose.look[0], pose.look[1]],
    });
    deps.setLastViewPose(pose);
  };

  const warpTo = (
    target: FastTravelPose,
    label = 'destination',
    warpOpts: FastTravelWarpOptions = {},
  ): void => {
    if (deps.isStopped() || !deps.app?.spec) return;
    cancelWarp();
    const spec = deps.app.spec;
    const from = deps.readOriginPose();
    const sampler = deps.getSampler();

    if (warpOpts.recordHistory !== false) {
      deps.setHistory(
        pushWarpHistory(
          deps.getHistory(),
          deps.getLastArrivalLabel(),
          from,
          spec.circumferenceM,
          deps.nowMs(),
        ),
      );
      deps.renderHistory();
    }

    const guarded = guardOneillWarpTarget(target, spec, sampler);
    const arrivalProfile = deps.getArrivalProfile();
    const shouldApplyProfile =
      warpOpts.applyProfile === undefined ? arrivalProfile !== 'walk' : warpOpts.applyProfile;
    const finalTarget = shouldApplyProfile
      ? applyArrivalProfile(guarded.pose, arrivalProfile, spec, guarded.groundH, true)
      : guarded.pose;

    const nudgeNote = guarded.nudgedFromWindow
      ? ` (nudged from glass Window Strip onto Land Strip ${guarded.stripNumber}/${guarded.totalLandStrips})`
      : '';
    deps.setLastArrivalLabel(label);

    const instant =
      deps.isReducedMotion() || deps.swoopDurationMs <= 0 || !deps.win?.requestAnimationFrame;

    if (instant) {
      applySimPose(finalTarget, true);
      deps.setStatus(
        `Arrived at ${label} (${finalTarget.mode}, ${Math.round(finalTarget.pos.h)} m)${nudgeNote}.`,
      );
      deps.setOpen(false);
      return;
    }

    swooping = true;
    const startMs = deps.nowMs();
    deps.app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    const { progressEl, progressTextEl } = deps.getProgressEls();
    if (progressEl && progressTextEl) {
      progressTextEl.textContent = `Warping to ${label}...`;
      progressEl.hidden = false;
    }
    deps.setStatus(`Swooping to ${label}${nudgeNote}...`);
    deps.setOpen(false);

    const win = deps.win;
    const step = () => {
      if (deps.isStopped() || !swooping) return;
      const elapsed = Math.max(0, deps.nowMs() - startMs);
      const t01 = Math.min(1, elapsed / deps.swoopDurationMs);
      const approxPos = computeSwoopPose(from, finalTarget, t01, spec, 0, false).pos;
      const groundH = sampler(approxPos.ts0, approxPos.s, approxPos.u);
      const pose = computeSwoopPose(from, finalTarget, t01, spec, groundH, false);
      if (t01 >= 1) {
        swooping = false;
        swoopRafId = null;
        if (progressEl) progressEl.hidden = true;
        applySimPose(finalTarget, true);
        deps.setStatus(
          `Arrived at ${label} (${finalTarget.mode}, ${Math.round(finalTarget.pos.h)} m)${nudgeNote}.`,
        );
        return;
      }
      applySimPose(pose, false);
      swoopRafId = win.requestAnimationFrame(step);
    };
    swoopRafId = win.requestAnimationFrame(step);
  };

  const importAndWarp = (rawInput: string): ParsedWarpImport | null => {
    if (deps.isStopped() || !deps.app?.spec) return null;
    const parsed = parseFastTravelImport(rawInput, deps.app.spec, deps.getSampler());
    if (!parsed.ok) {
      deps.setStatus(parsed.error);
      return null;
    }
    const { result } = parsed;
    const { importInput } = deps.getProgressEls();
    if (importInput) importInput.value = '';
    warpTo(result.pose, result.label, {
      applyProfile: false,
      recordHistory: true,
    });
    const notes: string[] = [];
    if (result.nudgedFromWindow) {
      notes.push(
        `nudged from glass Window Strip onto Land Strip ${result.stripNumber}/${result.totalLandStrips}`,
      );
    }
    if (result.clampedCeiling) {
      notes.push('clamped to 0.85 R cylinder ceiling');
    }
    if (notes.length > 0) {
      deps.setStatus(
        `Imported ${result.label} (${result.pose.mode}, ${Math.round(result.pose.pos.h)} m — ${notes.join('; ')}).`,
      );
    }
    return result;
  };

  const warpBack = (): boolean => {
    const history = deps.getHistory();
    if (deps.isStopped() || history.length === 0) return false;
    const [prev, ...rest] = history;
    if (!prev) return false;
    deps.setHistory(rest);
    deps.renderHistory();
    warpTo({ pos: prev.pos, look: prev.look, mode: prev.mode }, prev.label, {
      applyProfile: false,
      recordHistory: false,
    });
    return true;
  };

  const jumpBackTo = (historyId: string): boolean => {
    const history = deps.getHistory();
    if (deps.isStopped() || !historyId) return false;
    const idx = history.findIndex((h) => h.id === historyId);
    if (idx < 0) return false;
    const targetEntry = history[idx];
    if (!targetEntry) return false;
    deps.setHistory([...history.slice(0, idx), ...history.slice(idx + 1)]);
    deps.renderHistory();
    warpTo(
      { pos: targetEntry.pos, look: targetEntry.look, mode: targetEntry.mode },
      targetEntry.label,
      { applyProfile: false, recordHistory: true },
    );
    return true;
  };

  return {
    isSwooping: () => swooping,
    cancelWarp,
    warpTo,
    importAndWarp,
    warpBack,
    jumpBackTo,
  };
}
