// Scenarios 1-4 of the Complete Player Journey regression matrix (`#5992`):
// - `first-lap-resume`: cylinder start -> walk -> reload fresh reader
// - `two-tabs` (#5976): stale second tab hide/close + abandonment guard
// - `add-a-world` (#5974): record-level merge with empty, conflicting, new & holdsText sections
// - `failed-import` (#5975): partial write + rollback fault + recovery retry + byte-exact check
import { type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { cylinderPresets, ringKey, ringSpecFromSeed } from '@arcward/ringspec';
import { attachFirstLap } from '../first-lap/boot.ts';
import { createFirstLapModel, FIRST_LAP_STORAGE_PREFIX } from '../first-lap/model.ts';
import { createGameSaveRegistry } from '../save-registry/index.ts';
import {
  exportWorld,
  importWorld,
  readWorldFile,
  WorldRecoveryError,
} from '../world-file/format/index.ts';
import { applyForeignPlan, loadForeignMarks, planForeignMarks } from '../world-file/ui/foreign.ts';
import {
  assertStep,
  createIsolatedStorage,
  createTestAppHarness,
  createTestSaveEnv,
  createTwoStoreSaveWorld,
  FakeDomDocument,
  injectStorageWriteFault,
  JourneyAssertionError,
} from './storage-rig.ts';
import type { JourneyResult, JourneyStepTrace } from './types.ts';

export interface ScenarioRunOptions {
  /** Simulates the pre-fix failure mode on `#5976`, `#5974`, or `#5975` to prove fault detection. */
  readonly reproduceLegacyFault?: boolean;
  readonly seedTag?: string;
}

function posOnRing(spec: RingSpec, absS: number, u = 0): RingPos {
  const c = spec.circumferenceM;
  const wrapped = ((absS % c) + c) % c;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  return { ts0, s: wrapped - ts0 * TILE_BASE_M, u, h: 0 };
}

function wrapScenario(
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

/** 1. First Lap resume: cylinder start -> move -> reload -> restore cairn, direction, progress. */
export function runFirstLapResumeScenario(): Promise<JourneyResult> {
  const seed = 'cylinder:1:islandThree';
  return wrapScenario('first-lap-resume', '#4929', seed, async (steps) => {
    const island = ringSpecFromSeed(1n, 'Island', cylinderPresets.islandThree).spec;
    const storage = createIsolatedStorage();
    const m1 = createFirstLapModel({ storage });
    m1.setRing(island);
    m1.onView(posOnRing(island, 100), 0, 'walk');
    const started = m1.start();
    assertStep(
      started.ok && m1.state.phase === 'active',
      steps,
      'first-lap-resume',
      'start-lap',
      seed,
      'active lap started on cylinder',
      String(m1.state.phase),
    );

    const dist = Math.round(island.circumferenceM * 0.22);
    const stepCount = Math.ceil(dist / 40);
    for (let i = 1; i <= stepCount; i++) {
      m1.onView(posOnRing(island, 100 + (dist * i) / stepCount), i * 25, 'walk');
    }
    const activeBefore = m1.state;
    assertStep(
      activeBefore.phase === 'active' && activeBefore.progress.fraction > 0.15,
      steps,
      'first-lap-resume',
      'walk-forward',
      seed,
      'progress.fraction > 0.15',
      activeBefore.phase === 'active'
        ? activeBefore.progress.fraction.toFixed(3)
        : activeBefore.phase,
    );
    if (activeBefore.phase !== 'active') throw new Error('unreachable');
    m1.flush();

    // Fresh reader over the same storage simulating page reload.
    const fresh = createFirstLapModel({ storage });
    fresh.setRing(island);
    const resumed = fresh.state;
    assertStep(
      resumed.phase === 'active' &&
        resumed.cairnId === activeBefore.cairnId &&
        resumed.progress.direction === activeBefore.progress.direction &&
        Math.abs(resumed.progress.fraction - activeBefore.progress.fraction) < 1e-6 &&
        resumed.cairnPos.ts0 === activeBefore.cairnPos.ts0 &&
        Math.abs(resumed.cairnPos.s - activeBefore.cairnPos.s) < 1e-6,
      steps,
      'first-lap-resume',
      'fresh-reader-restore',
      seed,
      `cairn=${activeBefore.cairnId} dir=${activeBefore.progress.direction} progress=${activeBefore.progress.fraction.toFixed(4)}`,
      resumed.phase === 'active'
        ? `cairn=${resumed.cairnId} dir=${resumed.progress.direction} progress=${resumed.progress.fraction.toFixed(4)}`
        : resumed.phase,
    );

    return {
      freshReaderVerified: true,
      notes: 'Restored exact lap cairn, direction, and progress after reload into fresh reader.',
    };
  });
}

/** 2. Two tabs (#5976): reproduced stale-tab clobber + abandonment guard across A, B, fresh C. */
export function runTwoTabsScenario(opts: ScenarioRunOptions = {}): Promise<JourneyResult> {
  const seed = 'cylinder:1:islandThree';
  return wrapScenario('two-tabs', '#5976', seed, async (steps) => {
    const island = ringSpecFromSeed(1n, 'Island', cylinderPresets.islandThree).spec;
    const storage = createIsolatedStorage();
    const docA = new FakeDomDocument();
    const winA = new EventTarget();
    const docB = new FakeDomDocument();
    const winB = new EventTarget();
    const hA = createTestAppHarness(island, posOnRing(island, 100), ['first-lap']);
    const hB = createTestAppHarness(island, posOnRing(island, 100), ['first-lap']);

    const ctrlA = attachFirstLap(hA.app, {
      doc: docA as unknown as Document,
      win: winA,
      storage,
      playChime: () => {},
    });
    const ctrlB = attachFirstLap(hB.app, {
      doc: docB as unknown as Document,
      win: winB,
      storage,
      playChime: () => {},
    });

    try {
      const startBtnA = docA.body.findButton('Start a lap here');
      startBtnA?.click();
      const targetDist = 0.28 * island.circumferenceM;
      const walkSteps = Math.ceil(targetDist / 40);
      for (let i = 1; i <= walkSteps; i++) {
        hA.emitView(posOnRing(island, 100 + (targetDist * i) / walkSteps), i * 30, 'walk');
      }
      docA.visibilityState = 'hidden';
      docA.dispatchEvent(new Event('visibilitychange'));
      const writesAfterA = storage.writes;
      assertStep(
        ctrlA.model.state.phase === 'active' && ctrlA.model.state.progress.fraction > 0.2,
        steps,
        'two-tabs',
        'tab-a-saves-progress',
        seed,
        'tab A saves > 20% progress',
        ctrlA.model.state.phase,
      );

      // Simulate legacy pre-#5976 fault fixture if requested: stale tab B blindly writes its idle record.
      if (opts.reproduceLegacyFault) {
        const key = `${FIRST_LAP_STORAGE_PREFIX}${ringKey(island)}`;
        storage.setItem(key, JSON.stringify({ v: 1, active: null, completed: null }));
      } else {
        docB.visibilityState = 'hidden';
        docB.dispatchEvent(new Event('visibilitychange'));
        winB.dispatchEvent(new Event('pagehide'));
      }

      const freshC = createFirstLapModel({ storage });
      freshC.setRing(island);
      assertStep(
        !opts.reproduceLegacyFault
          ? storage.writes === writesAfterA &&
              freshC.state.phase === 'active' &&
              freshC.state.progress.fraction > 0.2
          : freshC.state.phase === 'active' && freshC.state.progress.fraction > 0.2,
        steps,
        'two-tabs',
        'fresh-tab-c-reads-a-progress',
        seed,
        'fresh tab C sees Tab A active progress (> 0.20) with 0 stale writes from B',
        freshC.state.phase === 'active'
          ? `phase=active progress=${freshC.state.progress.fraction.toFixed(3)}`
          : `phase=${freshC.state.phase} (clobbered by stale tab B)`,
      );

      // Repeat after abandonment in A: stale B hide/pagehide must never resurrect abandoned lap.
      const abandoned = ctrlA.model.abandon();
      assertStep(
        abandoned,
        steps,
        'two-tabs',
        'tab-a-abandons',
        seed,
        'abandon=true',
        String(abandoned),
      );
      docB.visibilityState = 'hidden';
      docB.dispatchEvent(new Event('visibilitychange'));
      winB.dispatchEvent(new Event('pagehide'));
      const freshAfterAbandon = createFirstLapModel({ storage });
      freshAfterAbandon.setRing(island);
      assertStep(
        freshAfterAbandon.state.phase === 'idle',
        steps,
        'two-tabs',
        'fresh-reader-post-abandon',
        seed,
        'phase=idle after abandonment + stale B close',
        freshAfterAbandon.state.phase,
      );

      return {
        freshReaderVerified: true,
        notes:
          'Stale tab B did not overwrite Tab A progress or resurrect abandoned lap in fresh reader.',
      };
    } finally {
      ctrlA.stop();
      ctrlB.stop();
    }
  });
}

/** 3. Add a world (#5974): empty, conflicting, new sections + bookmark/settings survival + attribution. */
export function runAddWorldScenario(opts: ScenarioRunOptions = {}): Promise<JourneyResult> {
  const seed = 'amber-hollow+tessaly-dawn';
  return wrapScenario('add-a-world', '#5974', seed, async (steps) => {
    const atlasKey = 'arcward.atlas.v1';
    const fastTravelKey = 'arcward.fasttravel.v1';
    const optionsKey = 'arcward.options.v1';
    const foreignStorage = createIsolatedStorage();
    const localStorage = createIsolatedStorage({
      [atlasKey]: JSON.stringify(['my-saved-bookmark']),
      [optionsKey]: JSON.stringify({ fov: 72 }),
    });
    const localRegistry = createGameSaveRegistry(createTestSaveEnv(localStorage));

    // Step 1: Merge an empty incoming file -> all existing progress/settings must survive.
    const emptyIncoming = createIsolatedStorage();
    const emptyFile = exportWorld({
      registry: createGameSaveRegistry(createTestSaveEnv(emptyIncoming)),
    });
    await importWorld(emptyFile, {
      mode: opts.reproduceLegacyFault ? 'replace' : 'merge',
      registry: localRegistry,
      ...(opts.reproduceLegacyFault ? {} : { include: (s) => s.kind !== 'settings' }),
    });
    assertStep(
      localStorage.getItem(atlasKey) === JSON.stringify(['my-saved-bookmark']),
      steps,
      'add-a-world',
      'merge-empty-world-file',
      seed,
      'existing bookmark preserved after empty file import',
      String(localStorage.getItem(atlasKey)),
    );

    // Step 2: Merge a file with conflicting atlas bookmark, conflicting settings, and new fasttravel + waypoints text.
    const friendStorage = createIsolatedStorage({
      [atlasKey]: JSON.stringify(['friend-bookmark']),
      [fastTravelKey]: JSON.stringify(['dawn-arch-gate']),
      [optionsKey]: JSON.stringify({ fov: 110 }),
      'arcward.waypoints.v1:amber-hollow': JSON.stringify([
        { id: 'wp-1', label: 'Friend ridge pin' },
      ]),
    });
    const friendRegistry = createGameSaveRegistry(createTestSaveEnv(friendStorage));
    const friendBytes = await new Response(
      exportWorld({ registry: friendRegistry, build: 'friend-test' }),
    ).arrayBuffer();
    const friendContents = await readWorldFile(new Blob([friendBytes]).stream());
    const importMode = opts.reproduceLegacyFault ? 'replace' : 'merge';
    const plan = await planForeignMarks(
      friendContents,
      localRegistry,
      importMode,
      (s) => s.kind !== 'settings',
    );
    const report = await importWorld(new Blob([friendBytes]).stream(), {
      mode: importMode,
      registry: localRegistry,
      include: (s) => s.kind !== 'settings',
    });
    const marks = applyForeignPlan(plan, {
      foreign: true,
      now: 1_700_000_000_000,
      storage: foreignStorage,
    });

    // Independent fresh reader checks merged state, new record once, surviving settings, and attribution.
    const freshReader = createGameSaveRegistry(createTestSaveEnv(localStorage));
    const atlasRecords = await freshReader.getSave('ring-atlas-bookmarks')?.dump();
    const atlasCount = atlasRecords?.length ?? 0;
    const survivedBookmark =
      localStorage.getItem(atlasKey) === JSON.stringify(['my-saved-bookmark']);
    const addedMissing = localStorage.getItem(fastTravelKey) === JSON.stringify(['dawn-arch-gate']);
    const survivedSettings = localStorage.getItem(optionsKey) === JSON.stringify({ fov: 72 });
    const cairnSec = report.sections.find((s) => s.holdsText);
    const markedForeign =
      marks.some((m) => m.save === 'waypoints' || m.save === 'fast-travel') &&
      loadForeignMarks(foreignStorage).some(
        (m) => m.save === 'waypoints' || m.save === 'fast-travel',
      );
    assertStep(
      survivedBookmark &&
        addedMissing &&
        survivedSettings &&
        atlasCount === 1 &&
        cairnSec !== undefined &&
        markedForeign,
      steps,
      'add-a-world',
      'fresh-reader-merge-and-attribution',
      seed,
      'existing bookmark & settings survive, missing record added once, holdsText attribution set',
      `atlas=${localStorage.getItem(atlasKey)} fasttravel=${localStorage.getItem(fastTravelKey)} options=${localStorage.getItem(optionsKey)} holdsText=${String(cairnSec?.holdsText)} marked=${String(markedForeign)}`,
    );

    return {
      freshReaderVerified: true,
      notes:
        'Merged empty/conflicting/new sections safely with settings intact and foreign holdsText flagged.',
    };
  });
}

/** 4. Failed import (#5975): partial write -> rollback fault -> clear fault -> retry -> byte-exact match. */
export function runFailedImportScenario(opts: ScenarioRunOptions = {}): Promise<JourneyResult> {
  const seed = 'amber-hollow:mine+friend';
  return wrapScenario('failed-import', '#5975', seed, async (steps) => {
    const target = createTwoStoreSaveWorld({
      'test.cairns.mine': JSON.stringify({ ringKey: 'mine', note: 'keep-mine' }),
      'test.options': JSON.stringify({ fov: 75 }),
    });
    const beforeSnapshot = target.local.snapshot();
    const incoming = createTwoStoreSaveWorld({
      'test.cairns.amber-hollow': JSON.stringify({ ringKey: 'amber-hollow', note: 'incoming' }),
      'test.options': JSON.stringify({ fov: 105 }),
    });
    const incomingBytes = exportWorld({ registry: incoming.registry, build: 'test' });

    const fault = injectStorageWriteFault(target.local, (key, value, original) => {
      if (key === 'test.options') throw new Error('quota exceeded on second store');
      if (key === 'test.cairns.mine' && !opts.reproduceLegacyFault) {
        throw new Error('rollback write blocked');
      }
      original(key, value);
    });

    let capturedError: unknown = null;
    try {
      await importWorld(incomingBytes, { mode: 'replace', registry: target.registry });
    } catch (err) {
      capturedError = err;
    }

    assertStep(
      capturedError instanceof WorldRecoveryError && capturedError.code === 'recovery-failed',
      steps,
      'failed-import',
      'detect-incomplete-rollback',
      seed,
      'WorldRecoveryError(code="recovery-failed") with retry handle',
      capturedError instanceof Error
        ? `${capturedError.name}:${capturedError.message}`
        : 'no error',
    );
    if (!(capturedError instanceof WorldRecoveryError)) {
      fault.clearFault();
      throw new Error('Expected WorldRecoveryError');
    }

    let retryWhileBlocked = true;
    try {
      retryWhileBlocked = await capturedError.retry();
      assertStep(
        retryWhileBlocked === false,
        steps,
        'failed-import',
        'retry-fails-while-fault-active',
        seed,
        'retry() === false while storage fault active',
        String(retryWhileBlocked),
      );
    } finally {
      fault.clearFault();
    }

    const retryRecovered = await capturedError.retry();
    assertStep(
      retryRecovered === true,
      steps,
      'failed-import',
      'retry-succeeds-after-restore',
      seed,
      'retry() === true once storage restored',
      String(retryRecovered),
    );

    // Fresh reader verifies every affected record matches the exact original values.
    const freshRegistry = createTwoStoreSaveWorld(Object.fromEntries(target.local.map.entries()));
    assertStep(
      freshRegistry.local.snapshot() === beforeSnapshot,
      steps,
      'failed-import',
      'fresh-reader-matches-originals',
      seed,
      beforeSnapshot,
      freshRegistry.local.snapshot(),
    );

    return {
      freshReaderVerified: true,
      notes:
        'Detected failed rollback warning, held retry across fault, and restored exact original records.',
    };
  });
}
