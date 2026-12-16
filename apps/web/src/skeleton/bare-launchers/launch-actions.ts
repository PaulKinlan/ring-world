// Per-launcher lazy load and action orchestration for bare-`/` launchers.
import type { CraftTier } from '@arcward/core';
import type { App } from '../../app.ts';
import type { BareLauncherUiSync } from './dom.ts';
import {
  closePortQuietly,
  defaultLoadBuilding,
  defaultLoadCraft,
  defaultLoadDigging,
  defaultLoadFlightAutopilot,
  defaultLoadWorldMarkings,
  safeObsError,
  safeObsEvent,
  sendFlyModeIfNeeded,
} from './loaders.ts';
import {
  type AttachBareRootLaunchersOptions,
  BARE_TOOL_HINTS,
  type BareDockToolId,
  type BareLauncherId,
  type BareLauncherLoaders,
  type BareLauncherRuntimeState,
  type LaunchOptions,
} from './types.ts';

export interface BareLaunchContext {
  readonly app: App;
  readonly state: BareLauncherRuntimeState;
  readonly doc: Document | undefined;
  readonly win: Window | undefined;
  readonly activeFlagNames: ReadonlySet<string>;
  readonly safeOpts: AttachBareRootLaunchersOptions;
  readonly loaders: BareLauncherLoaders;
  readonly ui: BareLauncherUiSync;
}

function markLoaded(ctx: BareLaunchContext, id: BareLauncherId): void {
  ctx.state.loaded.add(id);
  if (typeof ctx.safeOpts.onStateChange === 'function') {
    try {
      ctx.safeOpts.onStateChange(id, true);
    } catch (err) {
      safeObsError(err, { kind: 'bare-launcher.state', id });
    }
  }
}

/**
 * Tools are one at a time (#4828): opening Dig puts Build away and the other way round, so
 * two aim reticles are never on screen together. Draw's kit cannot be asked whether it is
 * open, so it is left as it is; only its pressed state moves.
 */
function closeOtherDockTools(state: BareLauncherRuntimeState, keep: BareDockToolId): void {
  try {
    if (keep !== 'digging' && state.diggingCtrl?.panelOpen) state.diggingCtrl.setPanelOpen(false);
    if (keep !== 'building' && state.buildingCtrl?.panelOpen)
      state.buildingCtrl.setPanelOpen(false);
  } catch (err) {
    safeObsError(err, { kind: 'bare-launcher.action', id: keep });
  }
}

async function launchFlightAutopilot(
  ctx: BareLaunchContext,
  safeLaunchOpts: LaunchOptions,
): Promise<boolean> {
  const { app, state, doc, activeFlagNames, loaders, ui } = ctx;
  const id: BareLauncherId = 'flight-autopilot';
  const mode = safeLaunchOpts.autopilotMode ?? 'panel';

  if (doc && typeof doc.dispatchEvent === 'function' && typeof CustomEvent !== 'undefined') {
    try {
      const openEv = new CustomEvent('arcward:open-flight-autopilot', {
        cancelable: true,
        detail: { open: true, mode },
      });
      if (!doc.dispatchEvent(openEv)) {
        state.activeAutopilotMode = mode === 'panel' ? null : mode;
        ui.syncAutopilotUi();
        return true;
      }
    } catch {
      // Fall through to selector / lazy loader if synthetic dispatch throws.
    }
  }
  if (activeFlagNames.has('flight-autopilot') && !state.autopilotCtrl) {
    ui.triggerExistingSelector('.aw-fa-pill');
    state.activeAutopilotMode = mode === 'panel' ? null : mode;
    ui.syncAutopilotUi();
    return true;
  }
  if (!state.autopilotCtrl) {
    ui.setLoading(id, true);
    try {
      const load = loaders.loadFlightAutopilot ?? defaultLoadFlightAutopilot;
      const next = await load(app);
      if (state.stopped) {
        next.stop();
        return false;
      }
      state.autopilotCtrl = next;
      markLoaded(ctx, id);
    } catch (err) {
      safeObsError(err, { kind: 'bare-launcher.load', id });
      return false;
    } finally {
      ui.setLoading(id, false);
    }
  }
  try {
    if (mode === 'panel') {
      state.autopilotCtrl.setOpen(!state.autopilotCtrl.open);
      if (!state.autopilotCtrl.active) state.activeAutopilotMode = null;
    } else {
      sendFlyModeIfNeeded(app);
      if (mode === 'cruise') {
        state.autopilotCtrl.setPreset('scenic');
      } else if (mode === 'tour') {
        state.autopilotCtrl.startScenicCircuit();
      } else if (mode === 'terrain-follow') {
        state.autopilotCtrl.setContourFollow(true);
        state.autopilotCtrl.setPreset('low-skim');
      } else if (mode === 'orbital-climb') {
        state.autopilotCtrl.startOrbitalClimb();
      }
      state.activeAutopilotMode = mode;
    }
  } catch (err) {
    safeObsError(err, { kind: 'bare-launcher.action', id });
    return false;
  }
  ui.syncAutopilotUi();
  return true;
}

async function launchCraft(
  ctx: BareLaunchContext,
  safeLaunchOpts: LaunchOptions,
): Promise<boolean> {
  const { app, state, activeFlagNames, safeOpts, loaders, ui } = ctx;
  const id: BareLauncherId = 'craft';
  const requestedTier = safeLaunchOpts.craftTier;

  if (activeFlagNames.has('craft') && !state.craftHandles) {
    ui.triggerExistingSelector('[data-panel="craft"] button');
    state.craftBarOpen = !state.craftBarOpen;
    ui.syncCraftUi();
    return true;
  }
  if (!loaders.loadCraft && !state.craftHandles) {
    const { craftUiApi } = await import('../../craft/bridge.ts');
    if (state.stopped) return false;
    const bridgedCraft = craftUiApi(app);
    if (typeof bridgedCraft.setCraftTier === 'function') {
      if (requestedTier !== undefined) {
        try {
          bridgedCraft.setCraftTier(requestedTier);
          state.currentCraftTier = requestedTier;
        } catch (err) {
          safeObsError(err, { kind: 'bare-launcher.action', id });
          return false;
        }
      } else {
        ui.triggerExistingSelector('[data-panel="craft"] button');
        state.craftBarOpen = !state.craftBarOpen;
      }
      ui.syncCraftUi();
      return true;
    }
  }
  const wasLoaded = Boolean(state.craftHandles);
  if (!state.craftHandles) {
    ui.setLoading(id, true);
    const modelsPort =
      !loaders.loadCraft && !activeFlagNames.has('models')
        ? (safeOpts.openRenderPort?.('__arcwardModelsPort') ?? null)
        : null;
    try {
      const onTelemetry = (t: {
        readonly tier: CraftTier;
        readonly speedMps: number;
        readonly altAglM: number;
        readonly energy: number;
      }) => {
        if (state.stopped) return;
        state.currentCraftTier = t.tier;
        if (state.craftMetaEl) {
          const spd = Number.isFinite(t.speedMps) ? `${t.speedMps.toFixed(0)} m/s` : '0 m/s';
          const alt = Number.isFinite(t.altAglM) ? `${t.altAglM.toFixed(0)} m AGL` : '0 m AGL';
          const energy = Number.isFinite(t.energy) ? `${Math.round(t.energy * 100)}%` : '100%';
          state.craftMetaEl.textContent = `${t.tier.toUpperCase()} · ${spd} · ${alt} · Energy ${energy}`;
        }
        ui.syncCraftUi();
      };
      const next = loaders.loadCraft
        ? await loaders.loadCraft(app, onTelemetry)
        : await defaultLoadCraft(app, onTelemetry, modelsPort);
      if (state.stopped) {
        next.stop();
        return false;
      }
      state.craftHandles = next;
      markLoaded(ctx, id);
    } catch (err) {
      closePortQuietly(modelsPort);
      safeObsError(err, { kind: 'bare-launcher.load', id });
      return false;
    } finally {
      ui.setLoading(id, false);
    }
  }

  try {
    if (requestedTier !== undefined) {
      state.currentCraftTier = requestedTier;
      state.craftHandles.ctrl.setCraftTier(requestedTier);
      state.craftBarOpen = true;
    } else if (!wasLoaded || state.currentCraftTier === 'none') {
      // First click immediately mounts Flycycle so the player can fly a craft right away.
      state.currentCraftTier = 'flycycle';
      state.craftHandles.ctrl.setCraftTier('flycycle');
      state.craftBarOpen = true;
    } else {
      state.craftBarOpen = !state.craftBarOpen;
    }
  } catch (err) {
    safeObsError(err, { kind: 'bare-launcher.action', id });
    return false;
  }
  ui.syncCraftUi();
  return true;
}

async function launchDigging(
  ctx: BareLaunchContext,
  launchOpts: LaunchOptions | undefined,
): Promise<boolean> {
  const { app, state, win, activeFlagNames, safeOpts, loaders, ui } = ctx;
  const id: BareLauncherId = 'digging';

  if (activeFlagNames.has('digging') && !state.diggingCtrl) {
    state.activeDockTool = 'digging';
    state.activeDockHint = BARE_TOOL_HINTS.digging;
    if (!ui.triggerExistingSelector('.aw-digging-hud button')) {
      win?.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyQ', key: 'Q', shiftKey: true, bubbles: true }),
      );
    }
    ui.syncDockUi();
    return true;
  }
  const wasLoaded = Boolean(state.diggingCtrl);
  if (!state.diggingCtrl) {
    ui.setLoading(id, true);
    let port: MessagePort | null = null;
    let simPort: MessagePort | null = null;
    try {
      port = safeOpts.openRenderPort?.('__arcwardDiggingRenderPort') ?? null;
      simPort = safeOpts.openSimPort?.('__arcwardDiggingSimPort') ?? null;
      const load = loaders.loadDigging ?? defaultLoadDigging;
      const next = await load(app, port, simPort);
      port = null;
      simPort = null;
      if (state.stopped) {
        next.stop();
        return false;
      }
      state.diggingCtrl = next;
      markLoaded(ctx, id);
    } catch (err) {
      closePortQuietly(port);
      closePortQuietly(simPort);
      safeObsError(err, { kind: 'bare-launcher.load', id });
      return false;
    } finally {
      ui.setLoading(id, false);
    }
  }
  try {
    const openNext =
      Boolean(launchOpts?.digImmediately) || !wasLoaded || !state.diggingCtrl.panelOpen;
    if (openNext) closeOtherDockTools(state, 'digging');
    state.diggingCtrl.setPanelOpen(openNext);
    if (launchOpts?.digImmediately) state.diggingCtrl.digAtView();
    state.activeDockTool = openNext ? 'digging' : null;
    state.activeDockHint = openNext ? BARE_TOOL_HINTS.digging : '';
  } catch (err) {
    safeObsError(err, { kind: 'bare-launcher.action', id });
    return false;
  }
  ui.syncDockUi();
  return true;
}

async function launchWorldMarkings(ctx: BareLaunchContext): Promise<boolean> {
  const { app, state, win, activeFlagNames, safeOpts, loaders, ui } = ctx;
  const id: BareLauncherId = 'world-markings';

  if (activeFlagNames.has('world-markings') && !state.markingsCtrl) {
    closeOtherDockTools(state, 'world-markings');
    state.activeDockTool = 'world-markings';
    state.activeDockHint = BARE_TOOL_HINTS['world-markings'];
    if (!ui.triggerExistingSelector('[data-panel="world-markings"] button')) {
      win?.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', key: 'x', bubbles: true }));
    }
    ui.syncDockUi();
    return true;
  }
  if (!state.markingsCtrl) {
    ui.setLoading(id, true);
    let port: MessagePort | null = null;
    try {
      port = safeOpts.openRenderPort?.('__arcwardWorldMarkingsPort') ?? null;
      const load = loaders.loadWorldMarkings ?? defaultLoadWorldMarkings;
      const next = await load(app, port);
      port = null;
      if (state.stopped) {
        next.stop();
        return false;
      }
      state.markingsCtrl = next;
      markLoaded(ctx, id);
    } catch (err) {
      closePortQuietly(port);
      safeObsError(err, { kind: 'bare-launcher.load', id });
      return false;
    } finally {
      ui.setLoading(id, false);
    }
  }
  closeOtherDockTools(state, 'world-markings');
  try {
    state.markingsCtrl.toggleKit();
  } catch (err) {
    safeObsError(err, { kind: 'bare-launcher.action', id });
    return false;
  }
  state.activeDockTool = 'world-markings';
  state.activeDockHint = BARE_TOOL_HINTS['world-markings'];
  ui.syncDockUi();
  return true;
}

async function launchBuilding(ctx: BareLaunchContext): Promise<boolean> {
  const { app, state, win, activeFlagNames, safeOpts, loaders, ui } = ctx;
  const id: BareLauncherId = 'building';

  if (activeFlagNames.has('building') && !state.buildingCtrl) {
    state.activeDockTool = 'building';
    state.activeDockHint = BARE_TOOL_HINTS.building;
    if (!ui.triggerExistingSelector('[data-panel="building"] button')) {
      win?.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'KeyB', key: 'B', shiftKey: true, bubbles: true }),
      );
    }
    ui.syncDockUi();
    return true;
  }
  const wasLoaded = Boolean(state.buildingCtrl);
  if (!state.buildingCtrl) {
    ui.setLoading(id, true);
    let port: MessagePort | null = null;
    try {
      port = safeOpts.openRenderPort?.('__arcwardBuildingRenderPort') ?? null;
      const load = loaders.loadBuilding ?? defaultLoadBuilding;
      const next = await load(app, port);
      port = null;
      if (state.stopped) {
        next.stop();
        return false;
      }
      state.buildingCtrl = next;
      markLoaded(ctx, id);
    } catch (err) {
      closePortQuietly(port);
      safeObsError(err, { kind: 'bare-launcher.load', id });
      return false;
    } finally {
      ui.setLoading(id, false);
    }
  }
  try {
    const openNext = wasLoaded ? !state.buildingCtrl.panelOpen : true;
    if (openNext) closeOtherDockTools(state, 'building');
    state.buildingCtrl.setPanelOpen(openNext);
    state.activeDockTool = openNext ? 'building' : null;
    state.activeDockHint = openNext ? BARE_TOOL_HINTS.building : '';
  } catch (err) {
    safeObsError(err, { kind: 'bare-launcher.action', id });
    return false;
  }
  ui.syncDockUi();
  return true;
}

export function executeBareLaunch(
  ctx: BareLaunchContext,
  id: BareLauncherId,
  launchOpts: LaunchOptions = {},
): Promise<boolean> {
  if (ctx.state.stopped || typeof id !== 'string' || !Object.hasOwn(BARE_TOOL_HINTS, id)) {
    return Promise.resolve(false);
  }
  const safeLaunchOpts: LaunchOptions =
    launchOpts && typeof launchOpts === 'object' ? launchOpts : {};
  safeObsEvent('bare_launcher.click', { id });

  if (id === 'flight-autopilot') return launchFlightAutopilot(ctx, safeLaunchOpts);
  if (id === 'craft') return launchCraft(ctx, safeLaunchOpts);
  if (id === 'digging') return launchDigging(ctx, launchOpts);
  if (id === 'world-markings') return launchWorldMarkings(ctx);
  return launchBuilding(ctx);
}
