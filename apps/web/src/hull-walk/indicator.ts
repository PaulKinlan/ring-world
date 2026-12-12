// Tether indicator for the hull walk (task web-hull-walk, design 60): what the boots are doing,
// how much tether is out, and the hatch / recall actions. Pure DOM: no innerHTML.
import { hullFallLimits } from './comfort.ts';
import type { HullReleaseReasonLike, HullWalkComfortSettings, HullWalkViewState } from './types.ts';

const RELEASE_TEXT: Readonly<Record<HullReleaseReasonLike, string>> = {
  jump: 'You jumped off the hull',
  speed: 'You moved too fast for the boots',
  gap: 'You stepped over a gap the boots could not hold',
  overload: 'Spin pulled harder than the boots can clamp',
  manual: 'You let go',
};

export interface HullWalkStatusText {
  readonly label: string;
  readonly detail: string;
}

/** Plain-language status for the current state (also used for the aria-live region). */
export function describeHullWalkStatus(view: HullWalkViewState): HullWalkStatusText {
  if (view.phase === 'drifting') {
    const reason = view.lastReleaseReason ? RELEASE_TEXT[view.lastReleaseReason] : 'You let go';
    return {
      label: 'Let go: drifting away from the ring',
      detail: `${reason}. The tether will catch you.`,
    };
  }
  if (view.phase === 'tether-returning') {
    return { label: 'Tether caught you', detail: 'Reeling you back to the hatch.' };
  }
  const load = Math.round(Math.max(0, Math.min(1, view.holdLoad)) * 100);
  return {
    label: 'Boots holding',
    detail: view.canExitAtHatch
      ? 'At the hatch. Cycle in to return to the undercroft.'
      : `Walk slowly; boot load ${load}%.`,
  };
}

export interface HullWalkIndicator {
  readonly root: HTMLElement;
  update(view: HullWalkViewState | null, comfort: HullWalkComfortSettings): void;
  onCycleIn(fn: () => void): void;
  onRecall(fn: () => void): void;
  destroy(): void;
}

function pct(v: number): string {
  const c = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
  return `${Math.round(c * 100)}%`;
}

export function createHullWalkIndicator(doc: Document): HullWalkIndicator {
  const root = doc.createElement('div');
  root.className = 'aw-hw';
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');
  root.hidden = true;

  const label = doc.createElement('div');
  label.className = 'aw-hw-label';
  const detail = doc.createElement('div');
  detail.className = 'aw-hw-detail';
  const bar = doc.createElement('div');
  bar.className = 'aw-hw-bar';
  bar.setAttribute('aria-hidden', 'true');
  const fill = doc.createElement('div');
  fill.className = 'aw-hw-fill';
  fill.style.width = '0%';
  bar.append(fill);

  const actions = doc.createElement('div');
  actions.className = 'aw-hw-actions';
  const cycleIn = doc.createElement('button');
  cycleIn.className = 'aw-hw-btn aw-hw-cycle-in';
  cycleIn.type = 'button';
  cycleIn.textContent = 'Cycle in through the hatch';
  cycleIn.hidden = true;
  const recall = doc.createElement('button');
  recall.className = 'aw-hw-btn aw-hw-recall';
  recall.type = 'button';
  recall.textContent = 'Reel in the tether';
  recall.hidden = true;
  actions.append(cycleIn, recall);

  root.append(label, detail, bar, actions);

  let cycleInFn: (() => void) | null = null;
  let recallFn: (() => void) | null = null;
  const onCycleInClick = (): void => cycleInFn?.();
  const onRecallClick = (): void => recallFn?.();
  cycleIn.addEventListener('click', onCycleInClick);
  recall.addEventListener('click', onRecallClick);

  let lastLabel = '';
  let lastDetail = '';

  return {
    root,
    update(view, comfort) {
      if (!view?.active) {
        root.hidden = true;
        return;
      }
      root.hidden = false;
      const text = describeHullWalkStatus(view);
      // Only touch text when it changes, so the live region announces transitions, not frames.
      if (text.label !== lastLabel) {
        label.textContent = text.label;
        lastLabel = text.label;
      }
      if (text.detail !== lastDetail) {
        detail.textContent = text.detail;
        lastDetail = text.detail;
      }
      const limits = hullFallLimits(comfort);
      let frac = 0;
      if (view.phase === 'drifting') {
        frac = Math.max(
          view.driftDistanceM / limits.maxDriftDistanceM,
          view.driftElapsedS / limits.maxDriftDurationS,
        );
      } else if (view.phase === 'tether-returning') {
        frac = 1 - view.tetherProgress;
      }
      fill.style.width = pct(frac);
      root.setAttribute('data-phase', view.phase);
      cycleIn.hidden = !(view.phase === 'walking' && view.canExitAtHatch);
      recall.hidden = view.phase !== 'drifting';
    },
    onCycleIn(fn) {
      cycleInFn = fn;
    },
    onRecall(fn) {
      recallFn = fn;
    },
    destroy() {
      cycleIn.removeEventListener('click', onCycleInClick);
      recall.removeEventListener('click', onRecallClick);
      cycleInFn = null;
      recallFn = null;
      root.remove();
    },
  };
}
