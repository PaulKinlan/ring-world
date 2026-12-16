// Stateful mutation, live-flag toggle, habitat preset, and reload handlers (`#6955`).
import { PROTOCOL_VERSION, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  A11Y_SETTINGS_CHANGE_EVENT,
  type A11yPreferences,
  normalizeA11yPreferences,
} from '@arcward/ui';
import type { App } from '../../app.ts';
import { buildFlagHubUrl } from '../../flag-hub/url.ts';
import { appendKeptQueryExtras } from '../../instant-class-switch/transform.ts';
import { hasBootConfigure } from '../../skeleton/flag-helpers.ts';
import type { FeatureFlag } from '../../skeleton/flags.ts';
import { navigateRingUrl } from '../../skeleton/spa-ring-nav.ts';
import { timeForT } from '../../world.ts';
import { clearOptionOverride } from '../living-ring-guidance.ts';
import { LIVING_RING_OPTION_SET } from '../packs.ts';
import {
  buildFieldPackOverrides,
  buildOptionsReloadFlagList,
  CAMERA_FOV_CHANGE_EVENT,
  clampCameraFovDeg,
  DEFAULT_CAMERA_FOV_DEG,
  DEFAULT_OPTIONS_PREFERENCES,
  FIELD_EXPLORATION_PACK_FLAGS,
  isFieldPackFullyEnabled,
  isLivingRingOptedOutByUmbrella,
  isOptionOptedOut,
  isRingTravelPackEnabled,
  OPTION_TOGGLE_CATALOG,
  RING_TRAVEL_PACK_FLAGS,
  resolveEffectiveOptionEnabled,
  resolveGraduatedBootFlags,
  saveOptionsPreferences,
  setRingTravelPackEnabled,
} from '../preferences.ts';
import { dispatchDocEvent, HABITAT_CHANGED_EVENT, safeCall, writeA11yPrefs } from './helpers.ts';
import type {
  AttachOptionsDrawerOptions,
  HabitatPresetId,
  HabitatSelectDetail,
  OptionsRuntimeState,
} from './types.ts';

interface CreateActionsParams {
  readonly app: App;
  readonly safeOpts: AttachOptionsDrawerOptions;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
  readonly state: OptionsRuntimeState;
  readonly flagMap: ReadonlyMap<string, FeatureFlag>;
  readonly urlRequested: ReadonlySet<string>;
  readonly activeFlagsSet: Set<string>;
  readonly pendingReloadFlags: Set<string>;
  readonly liveStops: Map<string, () => void>;
  readonly lowStart: boolean;
  readonly initialSearch: string;
  readonly applyHabitatSpec: (
    base: RingSpec,
    presetId: 'closed-habitat' | 'banded-habitat',
  ) => Promise<RingSpec> | RingSpec;
  readonly syncUi: () => void;
}

/** Creates the live-flag, preference, habitat, and reload action handlers bound to `state`. */
export function createOptionsActions(params: CreateActionsParams) {
  const {
    app,
    safeOpts,
    doc,
    win,
    storage,
    state,
    flagMap,
    urlRequested,
    activeFlagsSet,
    pendingReloadFlags,
    liveStops,
    lowStart,
    initialSearch,
    applyHabitatSpec,
    syncUi,
  } = params;

  const applyLiveFlag = (flagName: string): boolean => {
    if (state.stopped || liveStops.has(flagName) || activeFlagsSet.has(flagName)) return false;
    const def = flagMap.get(flagName);
    if (!def || typeof def.apply !== 'function') return false;
    try {
      const off = def.apply(app);
      liveStops.set(flagName, typeof off === 'function' ? off : () => {});
      activeFlagsSet.add(flagName);
      return true;
    } catch (err) {
      obs.error(err, { kind: 'options-drawer.apply', flag: flagName });
      return false;
    }
  };

  const stopLiveFlag = (flagName: string): boolean => {
    const off = liveStops.get(flagName);
    if (!off) return false;
    liveStops.delete(flagName);
    activeFlagsSet.delete(flagName);
    safeCall(off);
    return true;
  };

  const commitA11yPatch = (patch: Partial<A11yPreferences>): void => {
    state.a11yPrefs = normalizeA11yPreferences({ ...state.a11yPrefs, ...patch });
    writeA11yPrefs(storage, state.a11yPrefs);
    dispatchDocEvent(doc, A11Y_SETTINGS_CHANGE_EVENT, { preferences: { ...state.a11yPrefs } });
  };

  const setFovDeg = (nextDeg: number): number => {
    const clamped = clampCameraFovDeg(nextDeg);
    state.prefs = { ...state.prefs, fovDeg: clamped };
    saveOptionsPreferences(state.prefs, storage);
    safeCall(() => app?.setFov?.(clamped));
    dispatchDocEvent(doc, CAMERA_FOV_CHANGE_EVENT, { fovDeg: clamped });
    state.statusText =
      clamped === DEFAULT_CAMERA_FOV_DEG
        ? `Field of View reset to ${DEFAULT_CAMERA_FOV_DEG}°.`
        : `Field of View set to ${clamped}°.`;
    syncUi();
    return clamped;
  };

  const toggleMute = (wantMuted?: boolean): void => {
    const nextMuted = wantMuted ?? !state.prefs.audioMuted;
    if (nextMuted === state.prefs.audioMuted) return;
    state.prefs = { ...state.prefs, audioMuted: nextMuted };
    saveOptionsPreferences(state.prefs, storage);
    if (nextMuted) {
      state.preMuteGains = {
        ambienceGain: state.a11yPrefs.ambienceGain > 0 ? state.a11yPrefs.ambienceGain : 1,
        effectsGain: state.a11yPrefs.effectsGain > 0 ? state.a11yPrefs.effectsGain : 1,
      };
      commitA11yPatch({ ambienceGain: 0, effectsGain: 0 });
      state.statusText = 'Soundscape muted.';
    } else {
      const restore = state.preMuteGains ?? { ambienceGain: 1, effectsGain: 1 };
      state.preMuteGains = null;
      commitA11yPatch({
        ambienceGain: restore.ambienceGain,
        effectsGain: restore.effectsGain,
      });
      state.statusText = 'Soundscape unmuted.';
    }
    syncUi();
  };

  const selectHabitat = async (presetId: HabitatPresetId): Promise<boolean> => {
    if (state.stopped || !app?.spec || typeof app.updateRing !== 'function') {
      state.currentHabitat = presetId;
      syncUi();
      return false;
    }
    if (!state.baseOpenSpec && app.spec.ends !== 'caps') {
      state.baseOpenSpec = app.spec;
    }
    const base = state.baseOpenSpec ?? app.spec;
    const nextSpec = presetId === 'open' ? base : await applyHabitatSpec(base, presetId);
    if (state.stopped) return false;
    let curView: ReturnType<NonNullable<App['readCurrentView']>> = null;
    try {
      curView = app.readCurrentView?.() ?? null;
    } catch {
      curView = null;
    }
    const spawn: RingPos =
      presetId === 'open' && curView
        ? { ...curView.pos }
        : presetId === 'banded-habitat'
          ? {
              ts0: Math.floor(nextSpec.circumferenceM / 12 / TILE_BASE_M),
              s: (nextSpec.circumferenceM / 12) % TILE_BASE_M,
              u: -2_000,
              h: 1_400,
            }
          : { ts0: 0, s: 0, u: 0, h: 2_200 };
    const look: readonly [number, number] =
      presetId === 'open' && curView
        ? curView.look
        : presetId === 'banded-habitat'
          ? [Math.PI / 2, 0.14]
          : [Math.PI / 2, 0.06];
    const dayFrac = app.address?.t ?? 0.42;
    const timeS = timeForT(nextSpec, spawn, dayFrac, app.flags);
    const mode = presetId === 'open' ? (curView?.mode ?? 'fly') : 'fly';

    app.updateRing({
      spec: nextSpec,
      address: app.address,
      spawn,
      look,
      timeS,
      altM: spawn.h,
      mode,
      fromClass: app.spec.ringClass,
      toClass: nextSpec.ringClass,
      keepView: false,
    });
    if (presetId !== 'open') {
      app.sim?.send?.({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    }
    state.currentHabitat = presetId;
    const detail: HabitatSelectDetail = {
      presetId,
      ends: presetId === 'open' ? 'rim' : 'caps',
      bands: presetId === 'banded-habitat' ? 6 : 1,
    };
    dispatchDocEvent(doc, HABITAT_CHANGED_EVENT, detail);
    state.statusText =
      presetId === 'open'
        ? 'Switched to Open Ring.'
        : presetId === 'banded-habitat'
          ? 'Switched to 3-Land / 3-Window Habitat (ends: caps, bands: 6).'
          : 'Switched to Closed Habitat (ends: caps, bands: 1).';
    syncUi();
    return true;
  };

  const toggleOption = (flagName: string, explicit?: boolean): boolean => {
    if (state.stopped) return false;
    const currentlyOn = resolveEffectiveOptionEnabled(
      flagName,
      state.prefs,
      urlRequested,
      activeFlagsSet,
      { lowStart, pendingReloadFlags },
    );
    const nextOn = explicit ?? !currentlyOn;
    state.prefs = {
      ...state.prefs,
      flagOverrides: {
        ...state.prefs.flagOverrides,
        [flagName]: nextOn,
      },
    };
    saveOptionsPreferences(state.prefs, storage);

    const entry = OPTION_TOGGLE_CATALOG.find((item) => item.flag === flagName);
    const def = flagMap.get(flagName);
    const needsReload = entry?.applyMode === 'reload' || hasBootConfigure(def);

    if (!needsReload) {
      if (nextOn) {
        if (flagMap.has(flagName)) {
          applyLiveFlag(flagName);
          pendingReloadFlags.delete(flagName);
          state.statusText = `${entry?.label ?? flagName} enabled live.`;
        } else {
          pendingReloadFlags.delete(flagName);
          state.statusText = `${entry?.label ?? flagName} enabled (saved for next boot).`;
        }
      } else if (liveStops.has(flagName)) {
        stopLiveFlag(flagName);
        pendingReloadFlags.delete(flagName);
        state.statusText = `${entry?.label ?? flagName} disabled live.`;
      } else if (activeFlagsSet.has(flagName)) {
        pendingReloadFlags.add(flagName);
        state.statusText = `${entry?.label ?? flagName} saved — click Apply & Reload to disable boot-loaded feature.`;
      } else {
        pendingReloadFlags.delete(flagName);
        state.statusText = `${entry?.label ?? flagName} disabled.`;
      }
    } else {
      pendingReloadFlags.add(flagName);
      state.statusText = `${entry?.label ?? flagName} saved — click Apply & Reload to switch worker passes.`;
    }
    obs.event('options.toggle', { flag: flagName, enabled: nextOn });
    syncUi();
    return nextOn;
  };

  const resetOptionToAuto = (flagName: string): boolean => {
    if (state.stopped) return false;
    state.prefs = clearOptionOverride(state.prefs, flagName);
    saveOptionsPreferences(state.prefs, storage);
    const entry = OPTION_TOGGLE_CATALOG.find((item) => item.flag === flagName);
    const def = flagMap.get(flagName);
    const needsReload = entry?.applyMode === 'reload' || hasBootConfigure(def);
    const hasUrlPin = urlRequested.has(flagName) || isOptionOptedOut(urlRequested, flagName);
    const nextAuto =
      resolveEffectiveOptionEnabled(flagName, state.prefs, new Set(), new Set(), { lowStart }) &&
      !(
        LIVING_RING_OPTION_SET.has(flagName) &&
        isLivingRingOptedOutByUmbrella(urlRequested, flagName)
      );
    const differsFromBoot = nextAuto !== activeFlagsSet.has(flagName);

    if (!needsReload) {
      if (nextAuto) {
        if (flagMap.has(flagName) && !activeFlagsSet.has(flagName)) applyLiveFlag(flagName);
      } else if (liveStops.has(flagName)) {
        stopLiveFlag(flagName);
      }
      if (hasUrlPin || (!nextAuto && activeFlagsSet.has(flagName))) {
        pendingReloadFlags.add(flagName);
      } else {
        pendingReloadFlags.delete(flagName);
      }
      state.statusText = pendingReloadFlags.has(flagName)
        ? `${entry?.label ?? flagName} set to Automatic (${nextAuto ? 'On' : 'Off'}) — click Apply & Reload.`
        : `${entry?.label ?? flagName} returned to Automatic (${nextAuto ? 'On' : 'Off'}).`;
    } else {
      if (hasUrlPin || differsFromBoot) pendingReloadFlags.add(flagName);
      else pendingReloadFlags.delete(flagName);
      state.statusText = pendingReloadFlags.has(flagName)
        ? `${entry?.label ?? flagName} set to Automatic (${nextAuto ? 'On' : 'Off'}) — click Apply & Reload.`
        : `${entry?.label ?? flagName} returned to Automatic (${nextAuto ? 'On' : 'Off'}).`;
    }
    obs.event('options.auto', { flag: flagName, automaticEnabled: nextAuto });
    syncUi();
    return nextAuto;
  };

  const toggleFieldPack = (explicit?: boolean): boolean => {
    if (state.stopped) return false;
    const currentlyAllOn = isFieldPackFullyEnabled(state.prefs, urlRequested, activeFlagsSet);
    const nextOn = explicit ?? !currentlyAllOn;
    state.prefs = buildFieldPackOverrides(state.prefs, nextOn);
    saveOptionsPreferences(state.prefs, storage);

    let liveCount = 0;
    for (const flagName of FIELD_EXPLORATION_PACK_FLAGS) {
      if (nextOn) {
        if (flagMap.has(flagName)) {
          if (applyLiveFlag(flagName) || liveStops.has(flagName) || activeFlagsSet.has(flagName)) {
            liveCount += 1;
          }
        }
        pendingReloadFlags.delete(flagName);
      } else if (liveStops.has(flagName)) {
        stopLiveFlag(flagName);
        pendingReloadFlags.delete(flagName);
      } else if (activeFlagsSet.has(flagName)) {
        pendingReloadFlags.add(flagName);
      } else {
        pendingReloadFlags.delete(flagName);
      }
    }

    state.statusText = nextOn
      ? `Field Exploration Pack enabled (${liveCount}/${FIELD_EXPLORATION_PACK_FLAGS.length} live).`
      : 'Field Exploration Pack disabled.';
    obs.event('options.field-pack', { enabled: nextOn, liveCount });
    syncUi();
    return nextOn;
  };

  const toggleRingTravelPack = (explicit?: boolean): boolean => {
    if (state.stopped) return false;
    const currentlyAllOn = isRingTravelPackEnabled(state.prefs, urlRequested, activeFlagsSet);
    const nextOn = explicit ?? !currentlyAllOn;
    state.prefs = setRingTravelPackEnabled(state.prefs, nextOn);
    saveOptionsPreferences(state.prefs, storage);

    let liveCount = 0;
    for (const flagName of RING_TRAVEL_PACK_FLAGS) {
      const def = flagMap.get(flagName);
      if (nextOn) {
        if (def && !hasBootConfigure(def)) {
          if (applyLiveFlag(flagName) || liveStops.has(flagName) || activeFlagsSet.has(flagName)) {
            liveCount += 1;
          }
          pendingReloadFlags.delete(flagName);
        } else if (hasBootConfigure(def)) {
          pendingReloadFlags.add(flagName);
        } else if (activeFlagsSet.has(flagName)) {
          liveCount += 1;
          pendingReloadFlags.delete(flagName);
        } else {
          pendingReloadFlags.delete(flagName);
        }
      } else if (liveStops.has(flagName)) {
        stopLiveFlag(flagName);
        pendingReloadFlags.delete(flagName);
      } else if (activeFlagsSet.has(flagName)) {
        pendingReloadFlags.add(flagName);
      } else {
        pendingReloadFlags.delete(flagName);
      }
    }

    state.statusText = nextOn
      ? `Ring Travel Pack enabled (${liveCount}/${RING_TRAVEL_PACK_FLAGS.length} live).`
      : 'Ring Travel Pack disabled.';
    obs.event('options.ring-travel-pack', { enabled: nextOn, liveCount });
    syncUi();
    return nextOn;
  };

  const applyReload = (): string => {
    const search = win?.location?.search ?? '';
    const nextFlags = buildOptionsReloadFlagList(search, app?.flags ?? [], state.prefs, {
      lowStart,
      pendingReloadFlags,
    });
    const baseUrl = buildFlagHubUrl(
      app,
      nextFlags,
      win?.location
        ? {
            pathname: win.location.pathname ?? '/',
            search,
            hash: win.location.hash ?? '',
          }
        : undefined,
    );
    let currentParams: URLSearchParams;
    try {
      currentParams = new URLSearchParams(search);
    } catch {
      currentParams = new URLSearchParams();
    }
    const baseOut = appendKeptQueryExtras(baseUrl, {
      telemetry: currentParams.get('telemetry'),
      quality: currentParams.get('q'),
      tour: currentParams.get('tour') === '1',
      hash: win?.location?.hash ?? '',
    });
    const densityParam = currentParams.get('lifeDensity');
    let url = baseOut;
    if (densityParam === 'minimal' || densityParam === 'serene' || densityParam === 'rich') {
      const parsedOut = new URL(baseOut, 'https://arcward.app');
      parsedOut.searchParams.set('lifeDensity', densityParam);
      url = `${parsedOut.pathname}${parsedOut.search}${parsedOut.hash}`;
    }
    if (typeof safeOpts.navigate === 'function') {
      safeOpts.navigate(url);
    } else navigateRingUrl(url, { app, win });
    return url;
  };

  const resetDefaults = (): void => {
    state.prefs = DEFAULT_OPTIONS_PREFERENCES;
    if (state.resetDensity) state.resetDensity();
    else saveOptionsPreferences(state.prefs, storage);
    safeCall(() => app?.setFov?.(DEFAULT_CAMERA_FOV_DEG));
    dispatchDocEvent(doc, CAMERA_FOV_CHANGE_EVENT, { fovDeg: DEFAULT_CAMERA_FOV_DEG });
    for (const flagName of [...liveStops.keys()]) {
      if (!activeFlagsSet.has(flagName)) continue;
      stopLiveFlag(flagName);
    }
    for (const flagName of resolveGraduatedBootFlags(
      initialSearch,
      state.prefs,
      app?.flags ?? [],
    )) {
      const def = flagMap.get(flagName);
      if (def && !hasBootConfigure(def)) applyLiveFlag(flagName);
    }
    pendingReloadFlags.clear();
    state.statusText = 'Restored default core options.';
    syncUi();
  };

  return {
    applyLiveFlag,
    stopLiveFlag,
    commitA11yPatch,
    setFovDeg,
    toggleMute,
    selectHabitat,
    toggleOption,
    resetOptionToAuto,
    toggleFieldPack,
    toggleRingTravelPack,
    applyReload,
    resetDefaults,
  };
}
