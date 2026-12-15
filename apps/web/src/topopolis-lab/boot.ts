// Runtime boot bridge for `?flags=topopolis-sim`: mounts Clean-View-aware Topopolis Systems Lab,
// synchronizes a coupled multi-segment TopopolisBiosphereState with app ring state, and handles
// `Alt+Shift+T`, live fault/policy controls, time jumps, and 1-click "Switch to Topopolis".
import { PROTOCOL_VERSION } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import {
  advanceTopopolisYears,
  applyTopopolisScenario,
  createTopopolisBiosphereState,
  setTopopolisControls,
  stepTopopolisBiosphere,
  summarizeTopopolisBiosphere,
  type TopopolisBiosphereState,
  type TopopolisControlOverrides,
  type TopopolisScenarioId,
} from '@arcward/worldgen';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { timeForT } from '../world.ts';
import type { TopopolisHistorySample } from './renderers.ts';
import { createTopopolisLabView, type TopopolisLabView } from './view.ts';

export const TOPOPOLIS_LAB_OPEN_EVENT = 'arcward:open-topopolis-lab';
const MAX_HISTORY_SAMPLES = 96;

interface AttachTopopolisLabOptions {
  readonly openOnStart?: boolean;
  readonly document?: Document;
}

interface TopopolisLabHandle {
  (): void;
  readonly view: TopopolisLabView | null;
  readonly state: TopopolisBiosphereState;
}

/** Attaches the Topopolis Systems Lab HUD and simulator controller to a running `App`. */
export function attachTopopolisLab(
  app: App,
  opts: AttachTopopolisLabOptions = {},
): TopopolisLabHandle {
  const doc = opts.document ?? (typeof document !== 'undefined' ? document : undefined);
  let state = createTopopolisBiosphereState(app.spec?.seed ?? 1n, 8);
  let selectedSegment = 0;
  let disposed = false;
  const history: TopopolisHistorySample[] = [];

  const pushHistory = () => {
    const sum = summarizeTopopolisBiosphere(state);
    history.push({
      simYears: sum.simYears,
      meanDO: sum.meanDissolvedOxygen,
      meanTempC: sum.meanTempC,
      toolUseAptitude: sum.meanToolUseAptitude,
      preSteamTechIndex: sum.preSteamTechIndex,
      clades: sum.cladeTotals,
    });
    if (history.length > MAX_HISTORY_SAMPLES) {
      history.shift();
    }
  };
  pushHistory();

  const isTopopolisActive = (): boolean => app.spec?.generator === 'topopolis-v1';

  let view: TopopolisLabView | null = null;
  const refresh = () => {
    if (disposed || !view) return;
    view.render(state, selectedSegment, isTopopolisActive(), history);
  };

  const switchToTopopolis = () => {
    const baseName = app.address?.ring || 'topopolis-axial';
    const nextSpec = {
      ...ringSpecFromName(baseName, cylinderPresets.topopolis).spec,
      ...(app.spec?.seed !== undefined ? { seed: app.spec.seed } : {}),
    };
    const spawn = { ts0: 0, s: 0, u: 0, h: 20_000 };
    const look: readonly [number, number] = [Math.PI / 2, 0.08];
    const timeS = timeForT(nextSpec, spawn, app.address?.t ?? 0.42, app.flags);
    if (typeof app.updateRing === 'function') {
      app.updateRing({
        spec: nextSpec,
        address: app.address,
        spawn,
        look,
        timeS,
        altM: spawn.h,
        mode: 'fly',
        fromClass: app.spec?.ringClass ?? nextSpec.ringClass,
        toClass: nextSpec.ringClass,
        keepView: false,
      });
      app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    } else if (doc && typeof CustomEvent === 'function') {
      const qFlags = app.flags.includes('topopolis-sim')
        ? app.flags.join(',')
        : [...app.flags, 'topopolis-sim'].join(',');
      doc.dispatchEvent(
        new CustomEvent('arcward:world-lab-apply', {
          detail: {
            url: `/r/${encodeURIComponent(baseName)}?gen=topopolis-v1&ends=caps&flags=${encodeURIComponent(qFlags)}`,
            selection: { preset: 'topopolis', ends: 'caps', bands: 1, generator: 'topopolis-v1' },
          },
        }),
      );
    }
    state = createTopopolisBiosphereState(nextSpec.seed, state.segmentCount, state.controls);
    history.length = 0;
    pushHistory();
    refresh();
  };

  if (doc) {
    view = createTopopolisLabView(doc, {
      onSelectSegment(idx) {
        selectedSegment = Math.max(0, Math.min(state.segmentCount - 1, idx));
        refresh();
      },
      onScenario(scenario: TopopolisScenarioId) {
        applyTopopolisScenario(state, scenario);
        stepTopopolisBiosphere(state, 6);
        pushHistory();
        refresh();
      },
      onControlChange(overrides: Partial<TopopolisControlOverrides>) {
        setTopopolisControls(state, overrides);
        stepTopopolisBiosphere(state, 6);
        pushHistory();
        refresh();
      },
      onTimeJump(years: number) {
        advanceTopopolisYears(state, years, 48);
        pushHistory();
        refresh();
      },
      onSwitchToTopopolis: switchToTopopolis,
    });
    if (opts.openOnStart) view.setOpen(true);
    refresh();
  }

  const onKeyDown = (ev: Event) => {
    if (disposed || !doc || !view) return;
    const ke = ev as KeyboardEvent;
    if (ke.defaultPrevented || ke.repeat || ke.isComposing || ke.keyCode === 229) return;
    if (!ke.altKey || !ke.shiftKey || ke.ctrlKey || ke.metaKey) return;
    if (ke.code !== 'KeyT' && ke.key !== 'T' && ke.key !== 't') return;
    if (isEditableKeyTarget(ke, doc) || hasOpenModalDialog(doc) || isCleanViewActive(doc)) return;
    ke.preventDefault();
    view.setOpen(!view.isOpen());
    refresh();
  };

  const onOpenEvent = (ev: Event) => {
    if (disposed || !view) return;
    ev.preventDefault();
    view.setOpen(true);
    refresh();
  };

  if (doc) {
    doc.addEventListener('keydown', onKeyDown);
    doc.addEventListener(TOPOPOLIS_LAB_OPEN_EVENT, onOpenEvent);
  }
  const offRing = app.onRingChange?.((next) => {
    if (disposed) return;
    state = createTopopolisBiosphereState(next.spec.seed, state.segmentCount, state.controls);
    history.length = 0;
    pushHistory();
    refresh();
  });

  const timer = setInterval(() => {
    if (disposed || !view?.isOpen()) return;
    stepTopopolisBiosphere(state, 6);
    pushHistory();
    refresh();
  }, 1_000);

  const detach = (() => {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    offRing?.();
    if (doc) {
      doc.removeEventListener('keydown', onKeyDown);
      doc.removeEventListener(TOPOPOLIS_LAB_OPEN_EVENT, onOpenEvent);
    }
    view?.destroy();
    view = null;
  }) as TopopolisLabHandle;

  Object.defineProperty(detach, 'view', { get: () => view });
  Object.defineProperty(detach, 'state', { get: () => state });
  return detach;
}
