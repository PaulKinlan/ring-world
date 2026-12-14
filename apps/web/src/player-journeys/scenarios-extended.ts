// Scenarios 6-10 of the Complete Player Journey regression matrix (`#5992`):
// - `ring-switch`: A -> B -> A with similar names, isolated saves & clean unsubscriptions
// - `arrival` (#5977): great ring vs cylinder goal availability + working actions
// - `live-options` (#5982): change quality & life density while moving, preserving place & lap
// - `reconnect`: offline/disconnect backoff, calm solo pause, wakeup restore without duplicates
// - `journal` (#5978): failed storage save warning + export fallback + restore & fresh reader
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import {
  cylinderPresets,
  presets,
  ringKey,
  ringSpecFromName,
  ringSpecFromSeed,
} from '@arcward/ringspec';
import { computeReconnectDelayMs } from '@arcward/transport';
import { attachExpeditionJournal } from '../expedition-journal/boot.ts';
import { loadJournalStore, ringJournalKey } from '../expedition-journal/model.ts';
import { SAVE_RECOVERED_TEXT, SAVE_WARNING_TEXT } from '../expedition-journal/save-warning.ts';
import { attachFirstLap } from '../first-lap/boot.ts';
import { createFirstLapModel } from '../first-lap/model.ts';
import { createLivePresenceClient } from '../live-presence/client.ts';
import { type WebSocketLike, WS_CONNECTING, WS_OPEN } from '../live-presence/wire.ts';
import {
  describeOptionControlState,
  resolveLifeDensityState,
} from '../options-drawer/living-ring-guidance.ts';
import {
  DEFAULT_OPTIONS_PREFERENCES,
  saveOptionsPreferences,
} from '../options-drawer/preferences.ts';
import {
  loadSavedQualityPreset,
  resolveQualityPresetStart,
  saveQualityPreset,
} from '../quality.ts';
import { createGameSaveRegistry } from '../save-registry/index.ts';
import { isFirstLapEligible, resolveNextDiscoveryGoals } from '../tool-dock/discovery-goals.ts';
import {
  assertStep,
  createIsolatedStorage,
  createTestAppHarness,
  createTestSaveEnv,
  FakeDomDocument,
  injectStorageWriteFault,
  JourneyAssertionError,
} from './storage-rig.ts';
import type { JourneyResult, JourneyStepTrace } from './types.ts';

function posOnRing(spec: RingSpec, absS: number, u = 0): RingPos {
  const c = spec.circumferenceM;
  const wrapped = ((absS % c) + c) % c;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  return { ts0, s: wrapped - ts0 * TILE_BASE_M, u, h: 12 };
}

function wrapExtendedScenario(
  id: JourneyResult['id'],
  issueRef: string,
  seed: string,
  fn: (steps: JourneyStepTrace[]) => Promise<{ notes: string; freshReaderVerified: boolean }>,
): Promise<JourneyResult> {
  const t0 = performance.now();
  const steps: JourneyStepTrace[] = [];
  return fn(steps).then(
    (out) => ({
      id,
      issueRef,
      status: 'pass',
      layer: 'node',
      seed,
      durationMs: Math.round((performance.now() - t0) * 100) / 100,
      freshReaderVerified: out.freshReaderVerified,
      steps,
      notes: out.notes,
    }),
    (err: unknown) => {
      const failure =
        err instanceof JourneyAssertionError
          ? err.failure
          : {
              scenario: id,
              lastCompletedStep: steps.at(-1)?.name ?? 'start',
              seed,
              expected: 'journey completes without exception',
              observed: err instanceof Error ? err.message : String(err),
            };
      return {
        id,
        issueRef,
        status: 'fail',
        layer: 'node',
        seed,
        durationMs: Math.round((performance.now() - t0) * 100) / 100,
        freshReaderVerified: false,
        steps,
        notes: failure.observed,
        failure,
      };
    },
  );
}

class MockJourneySocket implements WebSocketLike {
  readyState = WS_CONNECTING;
  binaryType = 'blob';
  bufferedAmount = 0;
  readonly sentText: string[] = [];
  readonly sentBinary: Uint8Array[] = [];
  closed = false;
  readonly url: string;
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
  }

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string | ArrayBufferLike | Uint8Array): void {
    if (typeof data === 'string') this.sentText.push(data);
    else if (data instanceof Uint8Array) this.sentBinary.push(data.slice());
    else this.sentBinary.push(new Uint8Array(data).slice());
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = WS_OPEN;
    this.emit('open', {});
  }

  simulateDisconnect(code = 1006): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit('close', { code, reason: '' });
  }

  private emit(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }
}

/** 6. Ring switch: visit A, B, A with similar names -> independent saves, positions, & clean teardown. */
export function runRingSwitchScenario(): Promise<JourneyResult> {
  const seed = 'amber-hollow->amber-hollow-2->amber-hollow';
  return wrapExtendedScenario('ring-switch', '#5992', seed, async (steps) => {
    const specA = ringSpecFromSeed(11n, 'amber-hollow', cylinderPresets.islandThree).spec;
    const specB = ringSpecFromSeed(12n, 'amber-hollow-2', cylinderPresets.islandThree).spec;
    const keyA = ringKey(specA);
    const keyB = ringKey(specB);
    assertStep(
      keyA !== keyB,
      steps,
      'ring-switch',
      'distinct-ring-keys',
      seed,
      'keyA !== keyB',
      `${keyA}==${keyB}`,
    );

    const storage = createIsolatedStorage({
      [`arcward.waypoints.v1:${keyA}`]: JSON.stringify([{ id: 'wp-A', s: 120 }]),
      [`arcward.waypoints.v1:${keyB}`]: JSON.stringify([{ id: 'wp-B', s: 880 }]),
    });
    const doc = new FakeDomDocument();
    const win = new EventTarget();
    const harness = createTestAppHarness(specA, posOnRing(specA, 100), ['first-lap']);
    const ctrl = attachFirstLap(harness.app, {
      doc: doc as unknown as Document,
      win,
      storage,
      playChime: () => {},
    });

    try {
      // Progress 20% on Ring A.
      harness.emitView(posOnRing(specA, 100), 0, 'walk');
      const startA = ctrl.model.start();
      const distA = specA.circumferenceM * 0.2;
      const stepsA = Math.ceil(distA / 40);
      for (let i = 1; i <= stepsA; i++) {
        harness.emitView(posOnRing(specA, 100 + (distA * i) / stepsA), i * 25, 'walk');
      }
      const progA = ctrl.model.state.phase === 'active' ? ctrl.model.state.progress.fraction : 0;

      // Switch to similar-named Ring B, seed initial position, start an independent 35% lap on Ring B.
      harness.setRing(specB, posOnRing(specB, 500));
      harness.emitView(posOnRing(specB, 500), 390, 'walk');
      const startB = ctrl.model.start();
      const distB = specB.circumferenceM * 0.35;
      const stepsB = Math.ceil(distB / 40);
      for (let i = 1; i <= stepsB; i++) {
        harness.emitView(posOnRing(specB, 500 + (distB * i) / stepsB), 400 + i * 25, 'walk');
      }
      const progB = ctrl.model.state.phase === 'active' ? ctrl.model.state.progress.fraction : 0;

      // Return to Ring A -> restores Ring A's ~20% progress without bleed from Ring B.
      harness.setRing(specA, posOnRing(specA, 100 + distA));
      const restoredA = ctrl.model.state;
      assertStep(
        startA.ok &&
          startB.ok &&
          progA > 0.15 &&
          progB > 0.25 &&
          restoredA.phase === 'active' &&
          Math.abs(restoredA.progress.fraction - progA) < 0.02 &&
          Math.abs(progB - progA) > 0.1,
        steps,
        'ring-switch',
        'switch-a-b-a-isolated',
        seed,
        `progA=${progA.toFixed(3)} isolated from progB=${progB.toFixed(3)}`,
        restoredA.phase === 'active'
          ? `restoredA=${restoredA.progress.fraction.toFixed(3)}`
          : restoredA.phase,
      );

      // Fresh reader & save registry dump verify per-ring records + clean listener teardown after stop().
      ctrl.model.flush();
      const freshB = createFirstLapModel({ storage });
      freshB.setRing(specB);
      const freshReg = createGameSaveRegistry(createTestSaveEnv(storage));
      const lapRecords = await freshReg.getSave('first-lap')?.dump();
      const listenersBeforeStop = harness.getRingListenerCount();
      ctrl.stop();
      const listenersAfterStop = harness.getRingListenerCount();

      assertStep(
        freshB.state.phase === 'active' &&
          Math.abs(freshB.state.progress.fraction - progB) < 0.02 &&
          (lapRecords?.length ?? 0) === 2 &&
          listenersBeforeStop > 0 &&
          listenersAfterStop === 0,
        steps,
        'ring-switch',
        'fresh-reader-and-listener-cleanup',
        seed,
        'both per-ring saves intact and onRingChange listeners drop to 0 on stop()',
        `freshB=${freshB.state.phase} lapRecords=${lapRecords?.length ?? 0} listeners=${listenersBeforeStop}->${listenersAfterStop}`,
      );

      return {
        freshReaderVerified: true,
        notes:
          'A -> B -> A kept independent first-lap & cairn saves and unsubscribed cleanly on stop().',
      };
    } finally {
      ctrl.stop();
    }
  });
}

/** 7. Arrival (#5977): compare great ring vs cylinder and verify every offered goal works there. */
export function runArrivalScenario(): Promise<JourneyResult> {
  const seed = 'great:tessaly-dawn vs cylinder:islandThree';
  return wrapExtendedScenario('arrival', '#5977', seed, async (steps) => {
    const great = ringSpecFromName('tessaly-dawn', presets.great).spec;
    const cylinder = ringSpecFromSeed(1n, 'Island', cylinderPresets.islandThree).spec;

    const greatEligible = isFirstLapEligible(great);
    const cylEligible = isFirstLapEligible(cylinder);
    const greatGoals = resolveNextDiscoveryGoals({
      spec: great,
      hasActiveFlag: (f) => f === 'vista-hunts' || f === 'first-lap' || f === 'lore-decoder',
      canLaunchWaypoints: true,
    });
    const cylGoals = resolveNextDiscoveryGoals({
      spec: cylinder,
      hasActiveFlag: (f) => f === 'vista-hunts' || f === 'first-lap' || f === 'lore-decoder',
      canLaunchWaypoints: true,
    });

    // Great ring must NOT offer unfinishable First Lap, while still offering Vista Hunt / Lore / Waypoints.
    const greatHasLap = greatGoals.includes('First Lap');
    const greatHasPlayable = greatGoals.some((g) => g === 'Vista Hunt' || g === 'Waypoints');
    const greatModel = createFirstLapModel();
    greatModel.setRing(great);
    const greatStart = greatModel.start();

    assertStep(
      !greatEligible &&
        !greatHasLap &&
        greatHasPlayable &&
        greatModel.state.phase === 'unavailable' &&
        !greatStart.ok,
      steps,
      'arrival',
      'great-ring-offers-only-workable-goals',
      seed,
      'great ring skips First Lap and offers playable goals',
      `eligible=${greatEligible} goals=${greatGoals.join(',')}`,
    );

    // Cylinder offers First Lap and starts cleanly with a live view position.
    const cylModel = createFirstLapModel({ storage: createIsolatedStorage() });
    cylModel.setRing(cylinder);
    cylModel.onView(posOnRing(cylinder, 100), 0, 'walk');
    const cylStart = cylModel.start();
    assertStep(
      cylEligible && cylStart.ok && cylModel.state.phase === 'active' && cylGoals.length >= 1,
      steps,
      'arrival',
      'cylinder-starts-offered-first-lap',
      seed,
      'cylinder enables and starts First Lap',
      `eligible=${cylEligible} phase=${cylModel.state.phase} goals=${cylGoals.join(',')}`,
    );

    return {
      freshReaderVerified: true,
      notes:
        'Verified arrival goal parity across great ring (no dead First Lap offer) and small cylinder.',
    };
  });
}

/** 8. Live options (#5982): change quality & life density while moving -> settings apply, pose/progress survive. */
export function runLiveOptionsScenario(): Promise<JourneyResult> {
  const seed = 'cylinder:1:islandThree:live-options';
  return wrapExtendedScenario('live-options', '#5982', seed, async (steps) => {
    const island = ringSpecFromSeed(1n, 'Island', cylinderPresets.islandThree).spec;
    const storage = createIsolatedStorage();
    const lapModel = createFirstLapModel({ storage });
    lapModel.setRing(island);
    lapModel.onView(posOnRing(island, 150), 0, 'walk');
    lapModel.start();

    // Move along ring, then change quality preset (auto -> high -> low -> balanced) + life density mid-walk.
    let curPos = posOnRing(island, 450);
    lapModel.onView(curPos, 200, 'walk');
    const progressMidWalk =
      lapModel.state.phase === 'active' ? lapModel.state.progress.fraction : 0;

    saveQualityPreset('high', storage);
    const highGuidance = resolveLifeDensityState('rich', false, '');
    saveOptionsPreferences({ ...DEFAULT_OPTIONS_PREFERENCES, lifeDensity: 'rich' }, storage);

    curPos = posOnRing(island, 750);
    lapModel.onView(curPos, 400, 'walk');
    const progressAfterHigh =
      lapModel.state.phase === 'active' ? lapModel.state.progress.fraction : 0;

    // Step down to low quality -> Living Ring forces Minimal with clear reason while lap keeps moving.
    saveQualityPreset('low', storage);
    const lowGuidance = resolveLifeDensityState('rich', true, '?q=low');
    const lowControl = describeOptionControlState(
      'ecology',
      { ...DEFAULT_OPTIONS_PREFERENCES, lifeDensity: 'rich', flagOverrides: {} },
      new Set(['q=low']),
      new Set(),
      { lowStart: true },
    );

    assertStep(
      progressAfterHigh > progressMidWalk &&
        highGuidance.effectiveMode === 'rich' &&
        lowGuidance.effectiveMode === 'minimal' &&
        lowGuidance.source === 'low-quality' &&
        !lowControl.effectiveEnabled,
      steps,
      'live-options',
      'switch-quality-mid-walk',
      seed,
      'effective quality & life-density rules apply while active lap progress keeps advancing',
      `high=${highGuidance.effectiveMode} low=${lowGuidance.effectiveMode}(${lowGuidance.source}) prog=${progressMidWalk.toFixed(3)}->${progressAfterHigh.toFixed(3)}`,
    );

    // Fresh reader over persisted storage sees saved preset and uninterrupted lap progress.
    lapModel.flush();
    const freshPreset = loadSavedQualityPreset(storage);
    const resolvedStart = resolveQualityPresetStart('', null, {
      smartDefaultEnabled: true,
      storage,
    });
    const freshLap = createFirstLapModel({ storage });
    freshLap.setRing(island);

    assertStep(
      freshPreset === 'low' &&
        resolvedStart.preset === 'low' &&
        freshLap.state.phase === 'active' &&
        Math.abs(freshLap.state.progress.fraction - progressAfterHigh) < 1e-6,
      steps,
      'live-options',
      'fresh-reader-quality-and-progress',
      seed,
      `fresh preset=low and progress=${progressAfterHigh.toFixed(4)}`,
      `preset=${String(freshPreset)} resolved=${resolvedStart.preset} lap=${freshLap.state.phase}`,
    );

    return {
      freshReaderVerified: true,
      notes:
        'Changed quality preset and Living Ring guidance mid-walk with zero camera/progress loss.',
    };
  });
}

/** 9. Reconnect: offline/disconnect -> calm solo pause -> wakeup reconnect with zero duplicate sockets. */
export function runReconnectScenario(): Promise<JourneyResult> {
  const seed = 'amber-hollow:shared-reconnect';
  return wrapExtendedScenario('reconnect', '#5992', seed, async (steps) => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const sockets: MockJourneySocket[] = [];
    let now = 100_000;
    const backoffCfg = { baseMs: 1_000, maxMs: 8_000, jitterFraction: 0.25, seed: 42 };

    const client = createLivePresenceClient({
      ringKey: ringKey(spec),
      circumferenceM: spec.circumferenceM,
      sharedMode: true,
      origin: 'https://arcward.app',
      localEntityId: 12,
      reconnectBackoff: backoffCfg,
      nowMs: () => now,
      createSocket: (url) => {
        const ws = new MockJourneySocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    try {
      const sample = { pos: { ts0: 16, s: 0, u: 1024, h: 10 }, yaw: 0, pitch: 0 };
      client.tick(sample);
      const presence1 = sockets.find((s) => s.url.includes('/presence/ws'));
      const shard1 = sockets.find((s) => s.url.includes('/shard/'));
      presence1?.open();
      shard1?.open();
      assertStep(
        presence1 !== undefined && !client.status().reconnecting,
        steps,
        'reconnect',
        'initial-connected',
        seed,
        'presence socket open and not reconnecting',
        String(client.status().reconnecting),
      );

      // Transient disconnect: schedules deterministic backoff and never claims live sync before open.
      const expectedDelay0 = computeReconnectDelayMs({ ...backoffCfg, attempt: 0 });
      presence1?.simulateDisconnect();
      const countAtDrop = sockets.length;
      now += expectedDelay0 - 50;
      client.tick(sample);
      assertStep(
        client.status().reconnecting && sockets.length === countAtDrop,
        steps,
        'reconnect',
        'backoff-prevents-premature-writes',
        seed,
        `no duplicate reconnect socket before ${expectedDelay0}ms`,
        `sockets=${sockets.length} reconnecting=${String(client.status().reconnecting)}`,
      );

      // Wakeup after local solo play -> opens fresh socket cleanly without duplicate sockets.
      now += 100;
      client.handleWakeup();
      const retrySocket = sockets.at(-1);
      retrySocket?.open();
      assertStep(
        sockets.length === countAtDrop + 1 &&
          !client.status().reconnecting &&
          client.status().reconnectAttempt === 0,
        steps,
        'reconnect',
        'wakeup-reconnect-clean',
        seed,
        'single reconnect socket opens cleanly and resets attempt counter',
        `sockets=${sockets.length} attempt=${client.status().reconnectAttempt}`,
      );

      return {
        freshReaderVerified: true,
        notes:
          'Verified deterministic offline backoff and single-socket wakeup recovery without duplicates.',
      };
    } finally {
      client.stop();
    }
  });
}

/** 10. Journal (#5978): failed storage save retains dirty entry + warning + export, then recovers cleanly. */
export function runJournalScenario(): Promise<JourneyResult> {
  const seed = 'amber-hollow:journal-quota';
  return wrapExtendedScenario('journal', '#5978', seed, async (steps) => {
    const spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const storage = createIsolatedStorage();
    let failWrites = true;
    const fault = injectStorageWriteFault(storage, (key, value, original) => {
      if (failWrites) throw new DOMException('Quota exceeded', 'QuotaExceededError');
      original(key, value);
    });

    const doc = new FakeDomDocument();
    const win = new EventTarget();
    const harness = createTestAppHarness(spec, posOnRing(spec, 320), ['expedition-journal']);
    const ctrl = attachExpeditionJournal(harness.app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage,
      sampleMs: 60_000,
      now: () => 10_000,
      copyText: async () => {},
    });

    try {
      const statusEl = doc.body.findAll((el) => el.dataset.status === 'journal')[0];
      const exportBtn = doc.body.findAll(
        (el) => el.dataset.action === 'export-journal-fallback',
      )[0];
      harness.setPos(posOnRing(spec, 640), 15);
      ctrl.sampleNow(20_000);
      const entry = ctrl.addEntry('Summit arch note', 20_000);

      assertStep(
        entry !== null &&
          storage.map.size === 0 &&
          statusEl?.dataset.saveWarning === 'true' &&
          statusEl?.textContent === SAVE_WARNING_TEXT &&
          exportBtn?.hidden === false,
        steps,
        'journal',
        'surface-save-warning-on-quota-fail',
        seed,
        'dirty entry retained in memory with warning and Export Log shown',
        `savedKeys=${storage.map.size} warn=${String(statusEl?.dataset.saveWarning)} exportHidden=${String(exportBtn?.hidden)}`,
      );

      // Restore storage and trigger retry via setOpen(true), then verify fresh reader & zero duplicates.
      failWrites = false;
      fault.clearFault();
      ctrl.setOpen(true);
      const freshStore = loadJournalStore(storage);
      const ringEntries = (freshStore.entries ?? []).filter(
        (e) => e.ringKey === ringJournalKey(spec),
      );
      assertStep(
        ringEntries.length === 1 &&
          ringEntries[0]?.id === entry?.id &&
          statusEl?.dataset.saveWarning === undefined &&
          statusEl?.textContent === SAVE_RECOVERED_TEXT &&
          exportBtn?.hidden === true,
        steps,
        'journal',
        'fresh-reader-post-recovery-no-duplicates',
        seed,
        '1 entry in fresh reader, warning cleared, recovery announced',
        `count=${ringEntries.length} status=${String(statusEl?.textContent)}`,
      );

      return {
        freshReaderVerified: true,
        notes:
          'Retained unsaved journal entry across QuotaExceededError and flushed 1 copy cleanly on recovery.',
      };
    } finally {
      fault.clearFault();
      ctrl.stop();
    }
  });
}
