// Lazy-loaded `?flags=survival` M5 Survival entry & coordinator (`#5967`, Design 75).
// Wires `@arcward/sim` (`survival`, `survival-camps`, `survival-death`, `survival-ladder`),
// `@arcward/worldgen` (`survival-profile`, `edibility`), Render Worker `SurvivalCuesPass`,
// `Check yourself & Camp` UI, one-time hints, survey danger & dropped-pack markers.
// Explore mode (`?flags=survival` off) pays zero startup bytes and zero runtime ticks.
import type { RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  INVENTORY_ACTION_EVENT,
  INVENTORY_HUD_EVENT,
  INVENTORY_READY_EVENT,
  SURVIVAL_ACTION_EVENT,
  SURVIVAL_HUD_EVENT,
  SURVIVAL_READY_EVENT,
} from '@arcward/sim';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { createSurvivalAudioBridge, type SurvivalAudioBridge } from './audio.ts';
import {
  type CheckPanelActionKind,
  mountCheckPanel,
  shouldIgnoreCheckShortcut,
} from './check-panel.ts';
import {
  parseBuildingEnclosureEvent,
  parseCraftEnvelopeEvent,
  parseEcologyEvent,
  SURVIVAL_BUILDING_ENCLOSURE_EVENT,
  SURVIVAL_CRAFT_ENVELOPE_EVENT,
  SURVIVAL_ECOLOGY_EVENT,
} from './events.ts';
import {
  buildSurveyDangerReadout,
  computeDroppedPackMarker,
  evaluateScreenCues,
  isFinitePos,
} from './helpers.ts';
import { mountSurvivalOverlays } from './overlays.ts';
import { createSurvivalRenderSender } from './render-bridge.ts';
import {
  loadSurvivalPreferences,
  nextUnseenSurvivalHint,
  resolveSurvivalPlayerId,
  saveSurvivalPreferences,
} from './save-store.ts';
import { createSurvivalSurfaceSampler } from './surface-sampler.ts';
import {
  type AttachSurvivalBridgeOptions,
  SURVIVAL_CHECK_KEY,
  SURVIVAL_POLL_MS,
  SURVIVAL_TOGGLE_KEY,
  type SurvivalActionOutcome,
  type SurvivalAppLike,
  type SurvivalBridgeController,
  type SurvivalBridgeSnapshot,
  type SurvivalHintId,
  type SurvivalPlayMode,
  type SurvivalSurveyDangerReadout,
} from './types.ts';
import { SurvivalWorldAdapter } from './world-adapter.ts';

export type { AttachSurvivalBridgeOptions, SurvivalBridgeController, SurvivalBridgeSnapshot };
export {
  SURVIVAL_BUILDING_ENCLOSURE_EVENT,
  SURVIVAL_CHECK_KEY,
  SURVIVAL_CRAFT_ENVELOPE_EVENT,
  SURVIVAL_ECOLOGY_EVENT,
  SURVIVAL_POLL_MS,
  SURVIVAL_TOGGLE_KEY,
};

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate listener / teardown seam errors so remaining cleanup continues.
  }
}

function own(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function prefersReducedMotion(win: Window | undefined): boolean {
  try {
    return win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}

/** Guards `Alt+Shift+B` against editable controls, wrong modifiers, IME, open modals, and Clean View. */
export function shouldIgnoreSurvivalHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || typeof e !== 'object') return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc?.activeElement)) return true;
  if (hasOpenModalDialog(doc)) return true;
  if (doc?.documentElement?.classList?.contains?.('aw-clean')) return true;
  if (doc?.body?.classList?.contains?.('aw-clean')) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null
      ) {
        return true;
      }
    } catch {
      // Ignore stub document querySelector failures.
    }
  }
  return false;
}

/** Attaches the lazy `?flags=survival` simulation & HUD coordinator onto `app`. */
export function attachSurvivalBridge(
  app: SurvivalAppLike,
  opts: AttachSurvivalBridgeOptions = {},
): SurvivalBridgeController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const rawInterval = opts.intervalMs ?? SURVIVAL_POLL_MS;
  const intervalMs =
    rawInterval === 0
      ? 0
      : Number.isFinite(rawInterval) && rawInterval > 0
        ? Math.min(2_147_483_647, Math.max(50, rawInterval))
        : SURVIVAL_POLL_MS;
  const storage = opts.storage === undefined ? globalThis.localStorage : opts.storage;
  const nowFn = opts.nowMs ?? (() => Date.now());
  const pathname = opts.pathname ?? win?.location?.pathname ?? '/';
  const playerId = resolveSurvivalPlayerId(opts.playerId);

  let prefs = loadSurvivalPreferences(storage);
  let visible = true;
  let stopped = false;
  let lastNotice = '';
  let lastSurveyDanger: SurvivalSurveyDangerReadout | null = null;
  const seenEvents = new WeakSet<Event>();

  const hasExplicitWaterLevel =
    typeof opts.waterLevelM === 'number' && Number.isFinite(opts.waterLevelM);
  const sampleSurface = opts.waterLevelM === undefined ? createSurvivalSurfaceSampler() : undefined;

  const adapter = new SurvivalWorldAdapter({
    storage,
    nowMs: nowFn,
    pathname,
    playerId,
    defaultNewRingMode: 'survival',
    getGroundHeightM: opts.getGroundHeightM,
    sampleSurface,
    waterLevelM: opts.waterLevelM ?? 0,
    hasExplicitWaterLevel,
  });

  const initView = app.readCurrentView?.();
  adapter.resetForRing(
    app.spec,
    initView?.pos ?? null,
    initView?.look ?? [0, 0],
    initView?.timeS ?? 0,
    'survival',
  );
  if (doc?.visibilityState === 'hidden') {
    adapter.setTabHidden(true, initView?.timeS);
  }

  const audioBridge: SurvivalAudioBridge | null =
    opts.audio !== undefined
      ? opts.audio
      : createSurvivalAudioBridge({ spec: app.spec, doc, win, ...opts.audioOptions });

  const renderSender = createSurvivalRenderSender(opts.renderPort);

  const buildControllerSnapshot = (): SurvivalBridgeSnapshot => {
    const snap = adapter.getSnapshot();
    const curView = app.readCurrentView?.();
    const yawRad = curView && Array.isArray(curView.look) ? (curView.look[0] ?? 0) : 0;
    const pos: RingPos =
      curView && isFinitePos(curView.pos) ? curView.pos : adapter.getWorld().view.pos;
    const reduced = prefersReducedMotion(win);
    const survHud = adapter.buildSurvivalHudDetail(visible, prefs.screenCuesEnabled, reduced);
    const invHud = adapter.buildInventoryHudDetail(visible);
    const packMarker = computeDroppedPackMarker(
      snap.spec,
      pos,
      yawRad,
      snap.deathSummary.droppedPack,
    );
    return {
      survival: survHud,
      inventory: invHud,
      view: {
        active: snap.activeMode === 'survival',
        visible,
        checkOpen: checkPanel.isOpen(),
        checkDialogOpen: checkPanel.isOpen(),
        ringKey: snap.ringKey,
        ringName: snap.spec?.name ?? '',
        scopeKey: snap.scopeKey,
        profile: snap.profile,
        currentDanger: snap.currentDanger,
        lastSurveyDanger,
        sharedSwitch: {
          isSharedWorld: snap.shared,
          activeMode: snap.activeMode,
          pendingMode: snap.pendingMode,
        },
        preferences: prefs,
        stopSuggestion: snap.stopSuggestion,
        droppedPackMarker: packMarker,
        deathSummary: snap.deathSummary,
        camps: snap.camps,
        activeCampLabel: snap.activeCampLabel,
        ladder: snap.ladder,
        nearbySpecies: snap.nearbySpecies,
        nearbySpeciesId: snap.nearbySpecies?.speciesId ?? null,
        nearbySpeciesLabel: snap.nearbySpecies?.speciesId ?? null,
        waterSafety: snap.waterSafety,
        onOptionBWindow: snap.onOptionBWindow,
        notice: lastNotice,
      } as SurvivalBridgeSnapshot['view'],
    };
  };

  const dispatchCustom = (type: string, detail: unknown): void => {
    if (!doc) return;
    safeCall(() => {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(type, { detail }));
      } else {
        doc.dispatchEvent({ type, detail } as unknown as Event);
      }
    });
  };

  const emitAllUi = (): void => {
    if (!doc) return;
    const snap = buildControllerSnapshot();
    const adapterSnap = adapter.getSnapshot();
    const reduced = prefersReducedMotion(win);
    const activeMode = adapterSnap.activeMode === 'survival' && !stopped;
    const cues = evaluateScreenCues(
      adapterSnap.survival,
      prefs.screenCuesEnabled && activeMode,
      reduced,
    );

    if (stopped) renderSender.clear();
    else renderSender.send(cues);

    dispatchCustom(SURVIVAL_HUD_EVENT, {
      ...snap.survival,
      active: activeMode,
      visible,
      alwaysMeters: prefs.alwaysMeters,
    });
    dispatchCustom(INVENTORY_HUD_EVENT, { ...snap.inventory, active: activeMode, visible });

    overlays.update({
      active: activeMode,
      visible,
      spec: adapterSnap.spec,
      sharedSwitch: snap.view.sharedSwitch,
      preferences: prefs,
      activeHintId: activeMode ? nextUnseenSurvivalHint(prefs) : null,
      surveyDanger: lastSurveyDanger ?? snap.view.currentDanger,
      droppedPackMarker: snap.view.droppedPackMarker,
    });
    checkPanel.update(snap);
  };

  const recordOutcome = (out: SurvivalActionOutcome): SurvivalActionOutcome => {
    lastNotice = out.message;
    emitAllUi();
    return out;
  };

  const dismissHint = (hintId: SurvivalHintId): void => {
    if (prefs.hintsSeen[hintId]) return;
    prefs = {
      ...prefs,
      hintsSeen: { ...prefs.hintsSeen, [hintId]: true },
    };
    saveSurvivalPreferences(storage, prefs);
    emitAllUi();
  };

  const handlePanelAction = (kind: CheckPanelActionKind): SurvivalActionOutcome => {
    adapter.syncView(app);
    switch (kind) {
      case 'forage':
        return recordOutcome(adapter.forageNearest());
      case 'eat':
        return recordOutcome(adapter.eatNearest());
      case 'drink':
        return recordOutcome(adapter.drinkHere());
      case 'gather':
        return recordOutcome(adapter.gatherMaterial());
      case 'salvage':
        return recordOutcome(adapter.salvageRuin());
      case 'make-camp': {
        const res = adapter.makeCamp();
        if (res.ok) {
          audioBridge?.triggerActionCue('shelter-warmth');
          if (!prefs.hintsSeen['make-camp']) {
            prefs = { ...prefs, hintsSeen: { ...prefs.hintsSeen, 'make-camp': true } };
            saveSurvivalPreferences(storage, prefs);
          }
        }
        return recordOutcome(res);
      }
      case 'repair-station': {
        const res = adapter.repairStation();
        if (res.ok) audioBridge?.triggerActionCue('visor-seal');
        return recordOutcome(res);
      }
      case 'fetch-pack':
        return recordOutcome(adapter.fetchDroppedPack());
      case 'wake': {
        const res = adapter.wakeNow(app);
        audioBridge?.triggerActionCue(
          adapter.getSnapshot().survival.pressurized ? 'visor-seal' : 'stamina-recover',
        );
        return recordOutcome(res);
      }
    }
  };

  const releaseLock = (): void => safeCall(() => app.exitPointerLock?.());

  const checkPanel =
    opts.mountFieldHud !== false
      ? mountCheckPanel(doc, {
          onAction: (kind) => void handlePanelAction(kind),
          onCraft: (recipeId) => {
            adapter.syncView(app);
            void recordOutcome(adapter.craftRecipe(recipeId));
          },
          onConsumeSlot: (idx) => {
            adapter.syncView(app);
            if (adapter.consumeSlot(idx)) emitAllUi();
          },
          onStoreSlot: (idx) => {
            adapter.syncView(app);
            void recordOutcome(adapter.storeSlotInCamp(idx));
          },
          onTakeCampItem: (itemId) => {
            adapter.syncView(app);
            void recordOutcome(adapter.takeItemFromCamp(itemId));
          },
          onToggleOpen: (open) => {
            if (open && !prefs.hintsSeen['check-yourself']) {
              prefs = { ...prefs, hintsSeen: { ...prefs.hintsSeen, 'check-yourself': true } };
              saveSurvivalPreferences(storage, prefs);
            }
            emitAllUi();
          },
          releasePointerLock: releaseLock,
        })
      : {
          isOpen: () => false,
          setOpen() {},
          update() {},
          stop() {},
        };

  const overlays =
    opts.mountFieldHud !== false
      ? mountSurvivalOverlays(doc, {
          onSelectNewRingMode: (mode: SurvivalPlayMode) => {
            prefs = { ...prefs, newRingMode: mode };
            saveSurvivalPreferences(storage, prefs);
            emitAllUi();
          },
          onRequestModeSwitch: (mode: SurvivalPlayMode) => {
            void recordOutcome(adapter.requestModeSwitch(mode));
          },
          onToggleAlwaysMeters: () => {
            prefs = { ...prefs, alwaysMeters: !prefs.alwaysMeters };
            saveSurvivalPreferences(storage, prefs);
            emitAllUi();
          },
          onToggleScreenCues: () => {
            prefs = { ...prefs, screenCuesEnabled: !prefs.screenCuesEnabled };
            saveSurvivalPreferences(storage, prefs);
            emitAllUi();
          },
          onDismissHint: dismissHint,
        })
      : { update() {}, stop() {} };

  const sampleNow = (): SurvivalBridgeSnapshot => {
    if (!stopped) {
      const stepped = adapter.step(app);
      const snap = stepped.snapshot;
      if (stepped.blackedOutNow) {
        lastNotice = `Blacked out (${snap.deathSummary.lastCause ?? 'hazard'}). Dropped non-worn pack.`;
      }
      safeCall(() => {
        audioBridge?.sync({
          airDensity: snap.survival.airDensity,
          pressurized: snap.survival.pressurized,
          sheltered: snap.survival.sheltered,
          warmth: snap.survival.warmth,
          oxygen: snap.survival.air,
          exertion: Math.max(snap.exertionNorm, snap.survival.hazards.hypoxia ? 0.65 : 0),
          chilled: snap.survival.hazards.chilled,
          hypoxic: snap.survival.hazards.hypoxia,
          active: snap.activeMode === 'survival',
        });
      });
    }
    emitAllUi();
    return buildControllerSnapshot();
  };

  const onReady = (): void => {
    if (!stopped) emitAllUi();
  };

  const onSurvivalAction = (ev: Event): void => {
    if (stopped) return;
    const rawDetail = (ev as CustomEvent<unknown>).detail;
    const action = own(rawDetail, 'action');
    if (typeof action !== 'string') return;
    if (action === 'drink') void handlePanelAction('drink');
    else if (action === 'eat') void handlePanelAction('eat');
    else if (action === 'rest-warm') {
      adapter.syncView(app);
      const res = adapter.restAtCamp();
      if (res.ok) audioBridge?.triggerActionCue('shelter-warmth');
      void recordOutcome(res);
    } else if (action === 'respawn') {
      void handlePanelAction('wake');
    } else if (action === 'toggle-always-meters') {
      prefs = { ...prefs, alwaysMeters: !prefs.alwaysMeters };
      saveSurvivalPreferences(storage, prefs);
      emitAllUi();
    }
  };

  const onInventoryAction = (ev: Event): void => {
    if (stopped) return;
    const rawDetail = (ev as CustomEvent<unknown>).detail;
    const action = own(rawDetail, 'action');
    if (action === 'craft') {
      const recipeId = own(rawDetail, 'recipeId');
      if (typeof recipeId === 'string' && recipeId) {
        adapter.syncView(app);
        void recordOutcome(adapter.craftRecipe(recipeId));
      }
    } else if (action === 'consume') {
      const idx = own(rawDetail, 'slotIndex');
      if (typeof idx === 'number') {
        adapter.syncView(app);
        adapter.consumeSlot(idx);
        emitAllUi();
      }
    } else if (action === 'drop-slot') {
      const idx = own(rawDetail, 'slotIndex');
      const qty = own(rawDetail, 'quantity');
      if (typeof idx === 'number') {
        adapter.syncView(app);
        adapter.dropSlot(idx, typeof qty === 'number' ? qty : 1);
        emitAllUi();
      }
    } else if (action === 'clear-overflow') {
      adapter.syncView(app);
      adapter.clearOverflow();
      emitAllUi();
    }
  };

  const onWeatherUpdate = (ev: Event): void => {
    if (stopped) return;
    const d = (ev as CustomEvent<unknown>).detail;
    if (!d || typeof d !== 'object') return;
    const rain = own(d, 'rain') ?? own(d, 'precip');
    const snow = own(d, 'snow');
    const wind = own(d, 'windMps');
    const precip =
      typeof rain === 'number' && Number.isFinite(rain)
        ? Math.max(
            0,
            Math.min(
              1,
              rain * 0.7 + (typeof snow === 'number' && Number.isFinite(snow) ? snow : 0),
            ),
          )
        : null;
    adapter.applyWeather(precip, typeof wind === 'number' && Number.isFinite(wind) ? wind : null);
  };

  const onBuildingEnclosure = (ev: Event): void => {
    if (stopped || !ev || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const parsed = parseBuildingEnclosureEvent((ev as CustomEvent<unknown>).detail);
    if (!parsed) return;
    adapter.applyBuildingEnclosure(parsed);
    emitAllUi();
  };

  const onEcologyUpdate = (ev: Event): void => {
    if (stopped || !ev || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const parsed = parseEcologyEvent((ev as CustomEvent<unknown>).detail);
    if (!parsed) return;
    adapter.applyEcology(parsed);
    emitAllUi();
  };

  const onCraftEnvelopeUpdate = (ev: Event): void => {
    if (stopped || !ev || seenEvents.has(ev)) return;
    seenEvents.add(ev);
    const parsed = parseCraftEnvelopeEvent((ev as CustomEvent<unknown>).detail);
    if (!parsed) return;
    adapter.applyCraftEnvelope(parsed);
    emitAllUi();
  };

  const onVisibilityChange = (): void => {
    if (stopped || !doc) return;
    const hidden = doc.visibilityState === 'hidden';
    const curView = app.readCurrentView?.();
    adapter.setTabHidden(hidden, curView?.timeS);
  };

  const onPageHide = (): void => {
    if (!stopped) adapter.saveNow();
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!doc) return;
    if (e.code === SURVIVAL_CHECK_KEY && e.altKey && e.shiftKey) {
      if (shouldIgnoreCheckShortcut(e, doc)) return;
      e.preventDefault();
      checkPanel.setOpen(!checkPanel.isOpen());
      return;
    }
    if (e.code !== SURVIVAL_TOGGLE_KEY || shouldIgnoreSurvivalHotkey(e, doc)) return;
    e.preventDefault();
    visible = !visible;
    emitAllUi();
  };

  const passiveOpts: AddEventListenerOptions = { passive: true };
  doc?.addEventListener(SURVIVAL_READY_EVENT, onReady);
  doc?.addEventListener(INVENTORY_READY_EVENT, onReady);
  doc?.addEventListener(SURVIVAL_ACTION_EVENT, onSurvivalAction);
  doc?.addEventListener(INVENTORY_ACTION_EVENT, onInventoryAction);
  doc?.addEventListener('arcward:weather', onWeatherUpdate);
  doc?.addEventListener('arcward:weather-coupled', onWeatherUpdate);
  doc?.addEventListener('visibilitychange', onVisibilityChange, passiveOpts);
  doc?.addEventListener(SURVIVAL_BUILDING_ENCLOSURE_EVENT, onBuildingEnclosure, passiveOpts);
  doc?.addEventListener(SURVIVAL_ECOLOGY_EVENT, onEcologyUpdate, passiveOpts);
  doc?.addEventListener(SURVIVAL_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeUpdate, passiveOpts);
  if (win && (win as unknown) !== (doc as unknown)) {
    win.addEventListener(SURVIVAL_BUILDING_ENCLOSURE_EVENT, onBuildingEnclosure, passiveOpts);
    win.addEventListener(SURVIVAL_ECOLOGY_EVENT, onEcologyUpdate, passiveOpts);
    win.addEventListener(SURVIVAL_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeUpdate, passiveOpts);
  }
  win?.addEventListener('pagehide', onPageHide, passiveOpts);
  win?.addEventListener('beforeunload', onPageHide, passiveOpts);
  win?.addEventListener('keydown', onKeyDown as EventListener);

  const simChannel = (
    app as {
      sim?: {
        on?: {
          (fn: (msg: Record<string, unknown>) => void): () => void;
          (type: string, fn: (msg: Record<string, unknown>) => void): () => void;
        };
      };
    }
  ).sim;

  const handleSimMessage = (msg: Record<string, unknown>, explicitType?: string): void => {
    if (stopped || !msg || typeof msg !== 'object') return;
    const kind = explicitType ?? own(msg, 'type');
    if (kind === 'craft') {
      const tel = own(msg, 'telemetry');
      if (tel && typeof tel === 'object') {
        adapter.applyCraftTelemetry(own(tel, 'mounted') === true, String(own(tel, 'tier') ?? ''));
        const snap = adapter.getSnapshot();
        safeCall(() =>
          audioBridge?.sync({
            airDensity: snap.survival.airDensity,
            pressurized: snap.survival.pressurized,
            sheltered: snap.survival.sheltered,
            warmth: snap.survival.warmth,
            oxygen: snap.survival.air,
            exertion: 0,
            chilled: snap.survival.hazards.chilled,
            hypoxic: snap.survival.hazards.hypoxia,
            active: snap.activeMode === 'survival',
          }),
        );
        emitAllUi();
      }
    } else if (kind === 'survey') {
      const spec = adapter.getSnapshot().spec;
      if (!spec) return;
      const curView = app.readCurrentView?.();
      const pos = curView && isFinitePos(curView.pos) ? curView.pos : adapter.getWorld().view.pos;
      const sectorRaw = own(msg, 'sector');
      const snap = adapter.getSnapshot();
      lastSurveyDanger = buildSurveyDangerReadout(
        spec,
        pos,
        typeof sectorRaw === 'string' ? sectorRaw : undefined,
        snap.currentDanger?.lensDetail ?? null,
      );
      if (!prefs.hintsSeen['danger-rating']) {
        prefs = { ...prefs, hintsSeen: { ...prefs.hintsSeen, 'danger-rating': true } };
        saveSurvivalPreferences(storage, prefs);
      }
      emitAllUi();
    }
  };

  const simUnsubs: Array<() => void> = [];
  if (simChannel?.on) {
    if (simChannel.on.length === 1) {
      const u = simChannel.on((msg) => handleSimMessage(msg));
      if (typeof u === 'function') simUnsubs.push(u);
    } else {
      const onTwo = simChannel.on as (
        type: string,
        fn: (msg: Record<string, unknown>) => void,
      ) => () => void;
      const uCraft = onTwo('craft', (msg) => handleSimMessage(msg, 'craft'));
      const uSurvey = onTwo('survey', (msg) => handleSimMessage(msg, 'survey'));
      if (typeof uCraft === 'function') simUnsubs.push(uCraft);
      if (typeof uSurvey === 'function') simUnsubs.push(uSurvey);
    }
  }
  const offSim = (): void => {
    for (const fn of simUnsubs) safeCall(fn);
  };

  const unsubRing = app.onRingChange?.((next) => {
    if (stopped || !next || typeof next !== 'object') return;
    adapter.saveNow();
    adapter.setPathname(win?.location?.pathname ?? pathname);
    adapter.resetForRing(next.spec, next.spawn, next.look, next.timeS, prefs.newRingMode);
    lastSurveyDanger = null;
    lastNotice = '';
    safeCall(() => audioBridge?.onRingSwap(next.spec));
    emitAllUi();
  });

  const timer =
    intervalMs > 0
      ? globalThis.setInterval(() => {
          if (!stopped) sampleNow();
        }, intervalMs)
      : undefined;

  sampleNow();
  obs.event('survival.boot', { ringKey: adapter.getSnapshot().ringKey });

  return {
    get visible() {
      return visible;
    },
    setVisible(next: boolean) {
      visible = Boolean(next);
      if (!stopped) emitAllUi();
    },
    toggleVisible() {
      visible = !visible;
      if (!stopped) emitAllUi();
    },
    openCheckYourself(open?: boolean) {
      checkPanel.setOpen(open ?? !checkPanel.isOpen());
    },
    setAlwaysMeters(on: boolean) {
      prefs = { ...prefs, alwaysMeters: Boolean(on) };
      saveSurvivalPreferences(storage, prefs);
      if (!stopped) emitAllUi();
    },
    setScreenCuesEnabled(on: boolean) {
      prefs = { ...prefs, screenCuesEnabled: Boolean(on) };
      saveSurvivalPreferences(storage, prefs);
      if (!stopped) emitAllUi();
    },
    setNewRingMode(mode: SurvivalPlayMode) {
      prefs = { ...prefs, newRingMode: mode };
      saveSurvivalPreferences(storage, prefs);
      if (!stopped) emitAllUi();
    },
    requestModeSwitch(mode: SurvivalPlayMode) {
      adapter.syncView(app);
      return recordOutcome(adapter.requestModeSwitch(mode));
    },
    makeCampHere(label?: string) {
      void label;
      return handlePanelAction('make-camp');
    },
    wakeFromBlackoutNow() {
      return handlePanelAction('wake');
    },
    fetchDroppedPackNow() {
      return handlePanelAction('fetch-pack');
    },
    storeInActiveCamp(slotIndex: number, count = 1) {
      adapter.syncView(app);
      return recordOutcome(adapter.storeSlotInCamp(slotIndex, count));
    },
    takeFromActiveCamp(itemId: string, count = 1) {
      adapter.syncView(app);
      return recordOutcome(adapter.takeItemFromCamp(itemId, count));
    },
    forageNearest() {
      return handlePanelAction('forage');
    },
    eatNearest() {
      return handlePanelAction('eat');
    },
    drinkHere() {
      return handlePanelAction('drink');
    },
    gatherMaterial() {
      return handlePanelAction('gather');
    },
    salvageRuin() {
      return handlePanelAction('salvage');
    },
    repairCurrentStation(stationId?: string) {
      adapter.syncView(app);
      return recordOutcome(adapter.repairStation(stationId));
    },
    dismissHint,
    sampleNow,
    getSnapshot: buildControllerSnapshot,
    stop() {
      if (stopped) return;
      stopped = true;
      visible = false;
      if (timer !== undefined) safeCall(() => globalThis.clearInterval(timer));
      safeCall(offSim);
      safeCall(unsubRing);
      safeCall(() => audioBridge?.stop());
      safeCall(() => renderSender.close());
      safeCall(() => checkPanel.stop());
      safeCall(() => overlays.stop());
      safeCall(() => doc?.removeEventListener(SURVIVAL_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(INVENTORY_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(SURVIVAL_ACTION_EVENT, onSurvivalAction));
      safeCall(() => doc?.removeEventListener(INVENTORY_ACTION_EVENT, onInventoryAction));
      safeCall(() => doc?.removeEventListener('arcward:weather', onWeatherUpdate));
      safeCall(() => doc?.removeEventListener('arcward:weather-coupled', onWeatherUpdate));
      safeCall(() => doc?.removeEventListener('visibilitychange', onVisibilityChange, passiveOpts));
      safeCall(() =>
        doc?.removeEventListener(
          SURVIVAL_BUILDING_ENCLOSURE_EVENT,
          onBuildingEnclosure,
          passiveOpts,
        ),
      );
      safeCall(() =>
        doc?.removeEventListener(SURVIVAL_ECOLOGY_EVENT, onEcologyUpdate, passiveOpts),
      );
      safeCall(() =>
        doc?.removeEventListener(SURVIVAL_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeUpdate, passiveOpts),
      );
      if (win && (win as unknown) !== (doc as unknown)) {
        safeCall(() =>
          win.removeEventListener(
            SURVIVAL_BUILDING_ENCLOSURE_EVENT,
            onBuildingEnclosure,
            passiveOpts,
          ),
        );
        safeCall(() =>
          win.removeEventListener(SURVIVAL_ECOLOGY_EVENT, onEcologyUpdate, passiveOpts),
        );
        safeCall(() =>
          win.removeEventListener(
            SURVIVAL_CRAFT_ENVELOPE_EVENT,
            onCraftEnvelopeUpdate,
            passiveOpts,
          ),
        );
      }
      safeCall(() => win?.removeEventListener('pagehide', onPageHide, passiveOpts));
      safeCall(() => win?.removeEventListener('beforeunload', onPageHide, passiveOpts));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener));
      adapter.saveNow();
      emitAllUi();
      safeCall(() => obs.event('survival.stop', {}));
    },
  };
}
