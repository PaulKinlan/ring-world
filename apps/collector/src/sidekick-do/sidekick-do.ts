// Durable Object keeping a player's sidekick stepping deterministic queued tasks on private `/r/`
// worlds after tab close (`v1:sidekick:<ownerId>:<n>`, Design 39 §7 & §9, task #4878).
import type { SidekickEvent, SidekickSnapshot } from '@arcward/core';
import type { Env } from '../env.ts';
import { verifySidekickOwnerRequest } from './auth.ts';
import {
  base64ToArrayBuffer,
  bytesToBase64,
  decodeSidekickSnapshotWire,
  encodeSidekickSnapshotWire,
  parseResolvedRefsMap,
} from './codec.ts';
import {
  formatStatusResponse,
  formatTakeBackResponse,
  methodNotAllowed,
  noStoreJson,
  type PersistedSidekickDoRecord,
  readJsonObjectBody,
} from './http.ts';
import { SidekickRunner } from './runner.ts';
import {
  resolveSidekickIdentity,
  SIDEKICK_DO_ALARM_INTERVAL_MS,
  SIDEKICK_DO_DAILY_CPU_MS,
  SIDEKICK_DO_MAX_OP_LOG,
  SIDEKICK_DO_MAX_WALL_MS,
  SIDEKICK_DO_PRIVATE_RETENTION_MS,
  SIDEKICK_DO_SLICE_MAX_CPU_MS,
  SIDEKICK_DO_SLICE_MAX_OPS,
  SIDEKICK_DO_VERSION,
  SIDEKICK_METRIC_ACTIVE,
  SIDEKICK_METRIC_ALARMS,
  SIDEKICK_METRIC_CPU_MS,
  type SidekickDoMetricEvent,
  type SidekickDoStateLike,
  type SidekickLease,
  type SidekickOwnerVerifier,
  type SidekickRecordedOp,
  type SidekickResolvedRefsMap,
  type SidekickStopReason,
  utcDayKey,
} from './types.ts';

const STORAGE_KEY_STATE = 'sidekick:state:v1';

export interface SidekickDoOptions {
  readonly env?: Partial<Env>;
  readonly ownerVerifier?: SidekickOwnerVerifier;
  readonly now?: () => number;
  readonly cpuNow?: () => number;
  readonly alarmIntervalMs?: number;
  readonly maxWallMs?: number;
  readonly dailyCpuMs?: number;
  readonly sliceMaxCpuMs?: number;
  readonly sliceMaxOps?: number;
  readonly privateRetentionMs?: number;
  readonly onMetric?: (event: SidekickDoMetricEvent) => void;
}

const clampPos = (v: unknown, fb: number) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fb;
const own = (rec: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(rec, key) ? rec[key] : undefined;

function defaultCpuNow(): number {
  const perf = (globalThis as { performance?: { now?: () => number } }).performance;
  return typeof perf?.now === 'function' ? perf.now() : Date.now();
}

/**
 * Durable Object owning one offline sidekick (`v1:sidekick:<ownerId>:<n>`):
 * versioned single-writer lease, private-world scoping, alarm-sliced deterministic runner,
 * daily CPU & wall-time caps, result op log for exact replay, 30-day purge, and zero brain calls.
 */
export class SidekickDO {
  readonly #state: SidekickDoStateLike;
  readonly #env: Partial<Env>;
  readonly #ownerVerifier?: SidekickOwnerVerifier;
  readonly #now: () => number;
  readonly #cpuNow: () => number;
  readonly #alarmIntervalMs: number;
  readonly #maxWallMs: number;
  readonly #dailyCpuMs: number;
  readonly #sliceMaxCpuMs: number;
  readonly #sliceMaxOps: number;
  readonly #privateRetentionMs: number;
  readonly #onMetric?: (event: SidekickDoMetricEvent) => void;

  #hydrated = false;
  #hydratingPromise: Promise<void> | null = null;
  #persistChain: Promise<void> = Promise.resolve();
  #record: PersistedSidekickDoRecord | null = null;

  constructor(state: SidekickDoStateLike, envOrOpts: SidekickDoOptions | Env = {}) {
    this.#state = state;
    const isEnv =
      envOrOpts &&
      typeof envOrOpts === 'object' &&
      ('OBS_DB' in envOrOpts || 'ENV' in envOrOpts || 'IDENTITY_SECRET' in envOrOpts);
    const o = isEnv
      ? ({ env: envOrOpts as Env } as SidekickDoOptions)
      : (envOrOpts as SidekickDoOptions);
    this.#env = o.env ?? {};
    this.#ownerVerifier = o.ownerVerifier;
    this.#now = typeof o.now === 'function' ? o.now : () => Date.now();
    this.#cpuNow = typeof o.cpuNow === 'function' ? o.cpuNow : defaultCpuNow;
    this.#alarmIntervalMs = clampPos(o.alarmIntervalMs, SIDEKICK_DO_ALARM_INTERVAL_MS);
    this.#maxWallMs = clampPos(o.maxWallMs, SIDEKICK_DO_MAX_WALL_MS);
    this.#dailyCpuMs = clampPos(o.dailyCpuMs, SIDEKICK_DO_DAILY_CPU_MS);
    this.#sliceMaxCpuMs = clampPos(o.sliceMaxCpuMs, SIDEKICK_DO_SLICE_MAX_CPU_MS);
    this.#sliceMaxOps = Math.max(1, Math.floor(clampPos(o.sliceMaxOps, SIDEKICK_DO_SLICE_MAX_OPS)));
    this.#privateRetentionMs = clampPos(o.privateRetentionMs, SIDEKICK_DO_PRIVATE_RETENTION_MS);
    this.#onMetric = o.onMetric;

    if (typeof this.#state.blockConcurrencyWhile === 'function') {
      void this.#state.blockConcurrencyWhile(() => this.#ensureHydrated());
    }
  }

  async fetch(request: Request): Promise<Response> {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return noStoreJson({ ok: false, error: 'invalid_url' }, 400);
    }
    await this.#ensureHydrated();

    const auth = this.#ownerVerifier
      ? await this.#ownerVerifier.verifyOwner(request)
      : await verifySidekickOwnerRequest(request, this.#env);
    if (!auth.ok)
      return noStoreJson({ ok: false, code: auth.code, error: auth.error }, auth.status);
    if (this.#record && this.#record.ownerId !== auth.ownerId) {
      return noStoreJson({ ok: false, code: 'forbidden_owner', error: 'owner_mismatch' }, 403);
    }

    if (url.pathname === '/status') {
      return request.method === 'GET'
        ? formatStatusResponse(this.#record, auth.ownerId)
        : methodNotAllowed('GET');
    }
    if (url.pathname === '/handoff') {
      return request.method === 'POST'
        ? this.#handleHandoff(request, auth.ownerId)
        : methodNotAllowed('POST');
    }
    if (url.pathname === '/take-back') {
      return request.method === 'POST'
        ? this.#handleTakeBack(request, auth.ownerId)
        : methodNotAllowed('POST');
    }
    if (url.pathname === '/ack') {
      return request.method === 'POST'
        ? this.#handleAck(request, auth.ownerId)
        : methodNotAllowed('POST');
    }
    return noStoreJson({ ok: false, error: 'not_found' }, 404);
  }

  async alarm(): Promise<void> {
    await this.#ensureHydrated();
    const rec = this.#record;
    if (!rec) return;

    const wallNow = this.#now();
    this.#emitMetric(SIDEKICK_METRIC_ALARMS, rec.metrics.alarms + 1, rec.doId, wallNow);

    if (rec.retentionExpiresAtMs !== null && wallNow >= rec.retentionExpiresAtMs) {
      this.#purgePrivatePayload(rec, wallNow, 'expired');
      await this.#clearAlarm();
      await this.#flushPersist();
      return;
    }

    if (rec.lease.holder !== 'server' || !rec.active || !rec.snapshotWire) {
      this.#record = {
        ...rec,
        active: false,
        metrics: { ...rec.metrics, alarms: rec.metrics.alarms + 1, active: 0 },
      };
      this.#enqueuePersist();
      await this.#clearAlarm();
      await this.#flushPersist();
      return;
    }

    const utcDay = utcDayKey(wallNow);
    let cpuMsToday = rec.metrics.cpuUtcDay === utcDay ? rec.metrics.cpuMsToday : 0;
    const alarms = rec.metrics.alarms + 1;

    if (wallNow - rec.startedAtMs >= this.#maxWallMs) {
      this.#haltActive(rec, wallNow, utcDay, cpuMsToday, alarms, 'cap_wall');
      await this.#scheduleRetentionAlarm(wallNow);
      await this.#flushPersist();
      return;
    }
    if (cpuMsToday >= this.#dailyCpuMs) {
      this.#haltActive(rec, wallNow, utcDay, cpuMsToday, alarms, 'cap_cpu');
      await this.#scheduleRetentionAlarm(wallNow);
      await this.#flushPersist();
      return;
    }

    const cpuStart = this.#cpuNow();
    const snapshot = decodeSidekickSnapshotWire(rec.snapshotWire, rec.ownerId);
    const runner = new SidekickRunner(
      {
        spec: snapshot.spec,
        state: snapshot.state,
        areaEdits: base64ToArrayBuffer(rec.areaEditsBase64),
      },
      { resolvedRefs: rec.resolvedRefs, tick: rec.tick, nextSeq: rec.nextSeq, cursor: rec.cursor },
    );

    const opsAdded: SidekickRecordedOp[] = [];
    const eventsAdded: SidekickEvent[] = [];
    let stopReason: SidekickStopReason = 'none';
    let finished = runner.isFinished;

    while (!finished && opsAdded.length < this.#sliceMaxOps) {
      const sliceCpu = Math.max(0, this.#cpuNow() - cpuStart);
      if (sliceCpu >= this.#sliceMaxCpuMs || cpuMsToday + sliceCpu >= this.#dailyCpuMs) {
        if (cpuMsToday + sliceCpu >= this.#dailyCpuMs) stopReason = 'cap_cpu';
        break;
      }
      const step = runner.stepSlice({ maxOps: 1, maxTicks: 16 });
      opsAdded.push(...step.opsEmitted);
      eventsAdded.push(...step.eventsEmitted);
      finished = step.finished;
      if (step.stopReason !== 'none') stopReason = step.stopReason;
    }

    const cpuDelta = Math.max(0.01, this.#cpuNow() - cpuStart);
    cpuMsToday = Number((cpuMsToday + cpuDelta).toFixed(3));
    const totalCpuMs = Number((rec.metrics.totalCpuMs + cpuDelta).toFixed(3));
    const cappedCpu = cpuMsToday >= this.#dailyCpuMs;
    if (cappedCpu && !finished) stopReason = 'cap_cpu';

    const stillActive = !finished && !cappedCpu && stopReason === 'none';
    const nextStopReason: SidekickStopReason = stillActive
      ? 'none'
      : stopReason === 'none'
        ? 'completed'
        : stopReason;

    const areaEdits = runner.exportAreaEdits();
    this.#record = {
      ...rec,
      active: stillActive,
      lastActivityAtMs: wallNow,
      retentionExpiresAtMs: wallNow + this.#privateRetentionMs,
      stopReason: nextStopReason,
      snapshotWire: encodeSidekickSnapshotWire({
        spec: snapshot.spec,
        state: runner.state,
        areaEdits: new ArrayBuffer(0),
      }),
      areaEditsBase64: bytesToBase64(areaEdits),
      tick: runner.tick,
      nextSeq: runner.nextSeq,
      cursor: runner.cursor,
      ops: [...rec.ops, ...opsAdded].slice(-SIDEKICK_DO_MAX_OP_LOG),
      events: [...rec.events, ...eventsAdded],
      metrics: { cpuMsToday, cpuUtcDay: utcDay, totalCpuMs, alarms, active: stillActive ? 1 : 0 },
    };
    this.#enqueuePersist();

    this.#emitMetric(SIDEKICK_METRIC_CPU_MS, cpuDelta, rec.doId, wallNow);
    this.#emitMetric(SIDEKICK_METRIC_ACTIVE, stillActive ? 1 : 0, rec.doId, wallNow);

    if (stillActive) await this.#scheduleAlarm(wallNow + this.#alarmIntervalMs);
    else await this.#scheduleRetentionAlarm(wallNow);
    await this.#flushPersist();
  }

  async #handleHandoff(request: Request, ownerId: string): Promise<Response> {
    const body = await readJsonObjectBody(request);
    if (!body.ok) return body.response;
    const recBody = body.data;
    if (own(recBody, 'worldScope') !== 'private') {
      return noStoreJson(
        { ok: false, code: 'shared_world_disabled', error: 'SidekickDO accepts private /r/ only' },
        403,
      );
    }
    const leaseRaw = own(recBody, 'leaseVersion');
    if (typeof leaseRaw !== 'number' || !Number.isSafeInteger(leaseRaw) || leaseRaw < 0) {
      return noStoreJson(
        { ok: false, code: 'invalid_lease', error: 'leaseVersion >= 0 integer required' },
        400,
      );
    }

    let snapshot: SidekickSnapshot;
    let resolvedRefs: SidekickResolvedRefsMap;
    try {
      snapshot = decodeSidekickSnapshotWire(own(recBody, 'snapshot'), ownerId);
      resolvedRefs = parseResolvedRefsMap(own(recBody, 'resolvedRefs'));
    } catch (err) {
      return noStoreJson(
        {
          ok: false,
          code: 'invalid_snapshot',
          error: err instanceof Error ? err.message : 'invalid',
        },
        400,
      );
    }
    const identity = resolveSidekickIdentity(ownerId, snapshot.state.sidekick);
    if (!identity)
      return noStoreJson(
        { ok: false, code: 'forbidden_owner', error: 'sidekick identity mismatch' },
        403,
      );

    const cur = this.#record;
    if (cur && leaseRaw < cur.lease.version) {
      return noStoreJson(
        { ok: false, code: 'stale_lease', error: 'stale writer lease version', lease: cur.lease },
        409,
      );
    }
    if (cur?.lease.holder === 'server' && cur.active) {
      return noStoreJson(
        { ok: false, code: 'lease_conflict', error: 'server holds active lease', lease: cur.lease },
        409,
      );
    }

    const wallNow = this.#now();
    const utcDay = utcDayKey(wallNow);
    const cpuMsToday = cur?.metrics.cpuUtcDay === utcDay ? cur.metrics.cpuMsToday : 0;
    const hasWork = snapshot.state.queue.length > 0;
    const lease: SidekickLease = {
      holder: hasWork ? 'server' : 'client',
      version: Math.max(cur?.lease.version ?? 0, leaseRaw) + 1,
      ownerId: identity.ownerId,
      updatedAtMs: wallNow,
    };

    const nextRecord: PersistedSidekickDoRecord = {
      v: SIDEKICK_DO_VERSION,
      doId: identity.doId,
      ownerId: identity.ownerId,
      sidekickId: identity.sidekickId,
      lease,
      active: hasWork,
      worldScope: 'private',
      startedAtMs: wallNow,
      lastActivityAtMs: wallNow,
      retentionExpiresAtMs: wallNow + this.#privateRetentionMs,
      stopReason: hasWork ? 'none' : 'completed',
      snapshotWire: encodeSidekickSnapshotWire({ ...snapshot, areaEdits: new ArrayBuffer(0) }),
      areaEditsBase64: bytesToBase64(snapshot.areaEdits),
      resolvedRefs,
      tick: 1,
      nextSeq: 1,
      cursor: null,
      ops: [],
      events: [],
      metrics: {
        cpuMsToday,
        cpuUtcDay: utcDay,
        totalCpuMs: cur?.metrics.totalCpuMs ?? 0,
        alarms: cur?.metrics.alarms ?? 0,
        active: hasWork ? 1 : 0,
      },
    };
    this.#record = nextRecord;
    this.#enqueuePersist();
    this.#emitMetric(SIDEKICK_METRIC_ACTIVE, hasWork ? 1 : 0, identity.doId, wallNow);
    if (hasWork) await this.#scheduleAlarm(wallNow + this.#alarmIntervalMs);
    else await this.#clearAlarm();
    await this.#flushPersist();

    return noStoreJson({
      ok: true,
      doId: identity.doId,
      lease,
      active: hasWork,
      acceptedTasks: snapshot.state.queue.length,
      metrics: nextRecord.metrics,
    });
  }

  async #handleTakeBack(request: Request, ownerId: string): Promise<Response> {
    const body = await readJsonObjectBody(request);
    if (!body.ok) return body.response;
    const expectedRaw = own(body.data, 'expectedLeaseVersion');
    if (typeof expectedRaw !== 'number' || !Number.isSafeInteger(expectedRaw) || expectedRaw < 0) {
      return noStoreJson(
        { ok: false, code: 'invalid_lease', error: 'expectedLeaseVersion >= 0 integer required' },
        400,
      );
    }
    const rec = this.#record;
    if (!rec)
      return noStoreJson({ ok: false, code: 'no_handoff', error: 'no sidekick state stored' }, 404);
    if (rec.ownerId !== ownerId)
      return noStoreJson({ ok: false, code: 'forbidden_owner', error: 'owner mismatch' }, 403);
    if (expectedRaw !== rec.lease.version) {
      return noStoreJson(
        { ok: false, code: 'stale_lease', error: 'lease version mismatch', lease: rec.lease },
        409,
      );
    }

    // Revoke server lease BEFORE returning replay ops so any concurrent alarm tick is a no-op.
    const wallNow = this.#now();
    const nextLease: SidekickLease = {
      holder: 'client',
      version: rec.lease.version + 1,
      ownerId: rec.ownerId,
      updatedAtMs: wallNow,
    };
    const nextStop = rec.stopReason === 'none' ? 'revoked' : rec.stopReason;
    const updated: PersistedSidekickDoRecord = {
      ...rec,
      lease: nextLease,
      active: false,
      lastActivityAtMs: wallNow,
      stopReason: nextStop,
      metrics: { ...rec.metrics, active: 0 },
    };
    this.#record = updated;
    this.#enqueuePersist();
    await this.#clearAlarm();
    await this.#flushPersist();
    this.#emitMetric(SIDEKICK_METRIC_ACTIVE, 0, rec.doId, wallNow);
    return formatTakeBackResponse(updated, nextLease, nextStop);
  }

  async #handleAck(request: Request, ownerId: string): Promise<Response> {
    const body = await readJsonObjectBody(request);
    if (!body.ok) return body.response;
    const leaseRaw = own(body.data, 'leaseVersion');
    if (typeof leaseRaw !== 'number' || !Number.isSafeInteger(leaseRaw) || leaseRaw < 0) {
      return noStoreJson(
        { ok: false, code: 'invalid_lease', error: 'leaseVersion integer required' },
        400,
      );
    }
    const rec = this.#record;
    if (!rec) return noStoreJson({ ok: true, purged: true });
    if (rec.ownerId !== ownerId)
      return noStoreJson({ ok: false, code: 'forbidden_owner', error: 'owner mismatch' }, 403);
    if (leaseRaw !== rec.lease.version || rec.lease.holder !== 'client') {
      return noStoreJson(
        { ok: false, code: 'stale_lease', error: 'take-back must precede ack', lease: rec.lease },
        409,
      );
    }
    this.#purgePrivatePayload(rec, this.#now(), rec.stopReason);
    await this.#clearAlarm();
    await this.#flushPersist();
    return noStoreJson({ ok: true, purged: true, lease: this.#record?.lease ?? rec.lease });
  }

  #purgePrivatePayload(
    rec: PersistedSidekickDoRecord,
    wallNow: number,
    reason: SidekickStopReason,
  ): void {
    this.#record = {
      ...rec,
      active: false,
      lastActivityAtMs: wallNow,
      retentionExpiresAtMs: null,
      stopReason: reason,
      snapshotWire: null,
      areaEditsBase64: '',
      resolvedRefs: {},
      cursor: null,
      ops: [],
      events: [],
      metrics: { ...rec.metrics, active: 0 },
    };
    this.#enqueuePersist();
    this.#emitMetric(SIDEKICK_METRIC_ACTIVE, 0, rec.doId, wallNow);
  }

  #haltActive(
    rec: PersistedSidekickDoRecord,
    wallNow: number,
    cpuUtcDay: string,
    cpuMsToday: number,
    alarms: number,
    reason: SidekickStopReason,
  ): void {
    this.#record = {
      ...rec,
      active: false,
      lastActivityAtMs: wallNow,
      stopReason: reason,
      metrics: { ...rec.metrics, cpuUtcDay, cpuMsToday, alarms, active: 0 },
    };
    this.#enqueuePersist();
    this.#emitMetric(SIDEKICK_METRIC_ACTIVE, 0, rec.doId, wallNow);
  }

  #emitMetric(
    name: SidekickDoMetricEvent['name'],
    value: number,
    doId: string,
    atMs: number,
  ): void {
    this.#onMetric?.({ name, value, doId, atMs });
    this.#env.OBS_AE?.writeDataPoint({
      indexes: [doId.slice(0, 96)],
      blobs: [name, doId, this.#record?.stopReason ?? 'none'],
      doubles: [value, atMs],
    });
  }

  async #scheduleAlarm(atMs: number): Promise<void> {
    if (this.#state.storage?.setAlarm) await this.#state.storage.setAlarm(atMs);
  }

  async #scheduleRetentionAlarm(wallNow: number): Promise<void> {
    const exp = this.#record?.retentionExpiresAtMs;
    if (exp) await this.#scheduleAlarm(Math.max(wallNow + this.#alarmIntervalMs, exp));
  }

  async #clearAlarm(): Promise<void> {
    if (this.#state.storage?.deleteAlarm) await this.#state.storage.deleteAlarm();
  }

  #ensureHydrated(): Promise<void> {
    if (this.#hydrated) return Promise.resolve();
    if (!this.#hydratingPromise) {
      this.#hydratingPromise = this.#loadFromStorage().catch((err) => {
        this.#hydratingPromise = null;
        throw err;
      });
    }
    return this.#hydratingPromise;
  }

  async #loadFromStorage(): Promise<void> {
    const raw = await this.#state.storage?.get<PersistedSidekickDoRecord>(STORAGE_KEY_STATE);
    if (raw && typeof raw === 'object' && raw.v === SIDEKICK_DO_VERSION) this.#record = raw;
    this.#hydrated = true;
  }

  #enqueuePersist(): void {
    const snapshot = this.#record;
    const run = async () => {
      if (this.#state.storage && snapshot)
        await this.#state.storage.put(STORAGE_KEY_STATE, snapshot);
    };
    this.#persistChain = this.#persistChain.then(run, run);
  }

  async #flushPersist(): Promise<void> {
    await this.#persistChain;
  }
}
