// Durable Object keeping a player's sidekick stepping deterministic queued tasks on private `/r/`
// and shared `/w/` worlds after tab close (`v1:sidekick:<ownerId>:<n>`, Design 39 §7 & §9, #4878/#5808).
import type { SidekickEvent, SidekickSnapshot } from '@arcward/core';
import type { Env } from '../env.ts';
import { parseRingKey } from '../routes/world-validate.ts';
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
  type SubmitSidekickSharedJobOptions,
  submitSidekickSharedJobOps,
} from './shared/public.ts';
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
const STORAGE_KEY_SHARED_RING = 'sidekick:shared-ring:v1';

export interface SidekickDoOptions {
  readonly env?: Partial<Env>;
  readonly ownerVerifier?: SidekickOwnerVerifier;
  readonly resolveShard?: SubmitSidekickSharedJobOptions['resolveShard'];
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
const nonNegInt = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
const fail = (status: number, code: string, error: string, extra?: Record<string, unknown>) =>
  noStoreJson({ ok: false, code, error, ...extra }, status);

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
  readonly #resolveShard?: SubmitSidekickSharedJobOptions['resolveShard'];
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
  #sharedRingKey: string | null = null;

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
    const shards = this.#env.REGION_SHARD_DO;
    this.#resolveShard =
      typeof o.resolveShard === 'function'
        ? o.resolveShard
        : shards
          ? (shardId) => shards.get(shards.idFromName(shardId))
          : undefined;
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
    if (!auth.ok) return fail(auth.status, auth.code, auth.error);
    if (this.#record && this.#record.ownerId !== auth.ownerId)
      return fail(403, 'forbidden_owner', 'owner_mismatch');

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

    if (wallNow - rec.startedAtMs >= this.#maxWallMs || cpuMsToday >= this.#dailyCpuMs) {
      const cap = wallNow - rec.startedAtMs >= this.#maxWallMs ? 'cap_wall' : 'cap_cpu';
      this.#haltActive(rec, wallNow, utcDay, cpuMsToday, alarms, cap);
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
      if (
        (opsAdded.length > 0 && sliceCpu >= this.#sliceMaxCpuMs) ||
        cpuMsToday + sliceCpu >= this.#dailyCpuMs
      ) {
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

    let stillActive = !finished && !cappedCpu && stopReason === 'none';
    let nextStopReason: SidekickStopReason = stillActive
      ? 'none'
      : stopReason === 'none'
        ? 'completed'
        : stopReason;

    let acceptedOps: readonly SidekickRecordedOp[] = opsAdded;
    if (rec.worldScope === 'shared' && opsAdded.length > 0) {
      const res =
        this.#sharedRingKey && this.#resolveShard
          ? await submitSidekickSharedJobOps({
              ctx: {
                worldScope: 'shared',
                ringKey: this.#sharedRingKey,
                circumferenceM: snapshot.spec.circumferenceM,
                ownerId: rec.ownerId,
                expectedOwnerId: rec.ownerId,
                sidekick: rec.sidekickId,
                lease: rec.lease,
                expectedLeaseVersion: rec.lease.version,
                simTimeS: runner.tick * 0.5,
              },
              ops: opsAdded,
              resolveShard: this.#resolveShard,
            })
          : null;
      const latest = this.#record;
      if (
        !latest ||
        latest.lease.version !== rec.lease.version ||
        latest.lease.holder !== 'server' ||
        !latest.active
      ) {
        await this.#flushPersist();
        return;
      }
      acceptedOps = res ? res.submittedOps : [];
      if (!res || res.stopped) {
        stillActive = false;
        nextStopReason = res ? res.stopReason : 'blocked';
      }
    }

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
      ops: [...rec.ops, ...acceptedOps].slice(-SIDEKICK_DO_MAX_OP_LOG),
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
    const scopeRaw = own(recBody, 'worldScope');
    if (scopeRaw !== 'private' && scopeRaw !== 'shared') {
      return fail(403, 'shared_world_disabled', 'worldScope must be private or shared');
    }
    let nextRingKey: string | null = null;
    if (scopeRaw === 'shared') {
      const rawRing = own(recBody, 'ringKey');
      if (!this.#resolveShard || typeof rawRing !== 'string' || !rawRing.trim()) {
        return fail(
          403,
          'shared_world_disabled',
          'shared-world handoff requires REGION_SHARD_DO and ringKey',
        );
      }
      nextRingKey = parseRingKey(rawRing);
      if (!nextRingKey) return fail(400, 'invalid_ring_key', 'invalid ringKey');
    }
    const leaseRaw = nonNegInt(own(recBody, 'leaseVersion'));
    if (leaseRaw === null) return fail(400, 'invalid_lease', 'leaseVersion >= 0 integer required');

    let snapshot: SidekickSnapshot;
    let resolvedRefs: SidekickResolvedRefsMap;
    try {
      snapshot = decodeSidekickSnapshotWire(own(recBody, 'snapshot'), ownerId);
      resolvedRefs = parseResolvedRefsMap(own(recBody, 'resolvedRefs'));
    } catch (err) {
      return fail(400, 'invalid_snapshot', err instanceof Error ? err.message : 'invalid');
    }
    const identity = resolveSidekickIdentity(ownerId, snapshot.state.sidekick);
    if (!identity) return fail(403, 'forbidden_owner', 'sidekick identity mismatch');

    const cur = this.#record;
    if (cur && leaseRaw < cur.lease.version) {
      return fail(409, 'stale_lease', 'stale writer lease version', { lease: cur.lease });
    }
    if (cur?.lease.holder === 'server' && cur.active) {
      return fail(409, 'lease_conflict', 'server holds active lease', { lease: cur.lease });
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
      worldScope: scopeRaw,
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
    this.#sharedRingKey = nextRingKey;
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
      worldScope: scopeRaw,
      ...(nextRingKey ? { ringKey: nextRingKey } : {}),
      acceptedTasks: snapshot.state.queue.length,
      metrics: nextRecord.metrics,
    });
  }

  async #handleTakeBack(request: Request, ownerId: string): Promise<Response> {
    const body = await readJsonObjectBody(request);
    if (!body.ok) return body.response;
    const expectedRaw = nonNegInt(own(body.data, 'expectedLeaseVersion'));
    if (expectedRaw === null)
      return fail(400, 'invalid_lease', 'expectedLeaseVersion >= 0 integer required');
    const rec = this.#record;
    if (!rec) return fail(404, 'no_handoff', 'no sidekick state stored');
    if (rec.ownerId !== ownerId) return fail(403, 'forbidden_owner', 'owner mismatch');
    if (expectedRaw !== rec.lease.version)
      return fail(409, 'stale_lease', 'lease version mismatch', { lease: rec.lease });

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
    const leaseRaw = nonNegInt(own(body.data, 'leaseVersion'));
    if (leaseRaw === null) return fail(400, 'invalid_lease', 'leaseVersion integer required');
    const rec = this.#record;
    if (!rec) return noStoreJson({ ok: true, purged: true });
    if (rec.ownerId !== ownerId) return fail(403, 'forbidden_owner', 'owner mismatch');
    if (leaseRaw !== rec.lease.version || rec.lease.holder !== 'client') {
      return fail(409, 'stale_lease', 'take-back must precede ack', { lease: rec.lease });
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
    this.#sharedRingKey = null;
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
    if (this.#record?.retentionExpiresAtMs)
      await this.#scheduleAlarm(
        Math.max(wallNow + this.#alarmIntervalMs, this.#record.retentionExpiresAtMs),
      );
  }
  async #clearAlarm(): Promise<void> {
    if (this.#state.storage?.deleteAlarm) await this.#state.storage.deleteAlarm();
  }
  #ensureHydrated(): Promise<void> {
    if (this.#hydrated) return Promise.resolve();
    this.#hydratingPromise ??= this.#loadFromStorage().catch((err) => {
      this.#hydratingPromise = null;
      throw err;
    });
    return this.#hydratingPromise;
  }

  async #loadFromStorage(): Promise<void> {
    const raw = await this.#state.storage?.get<PersistedSidekickDoRecord>(STORAGE_KEY_STATE);
    if (raw && typeof raw === 'object' && raw.v === SIDEKICK_DO_VERSION) this.#record = raw;
    const ringMeta = await this.#state.storage?.get<{ ringKey?: string | null }>(
      STORAGE_KEY_SHARED_RING,
    );
    this.#sharedRingKey = typeof ringMeta?.ringKey === 'string' ? ringMeta.ringKey : null;
    this.#hydrated = true;
  }

  #enqueuePersist(): void {
    const snapshot = this.#record;
    const ringKey = this.#sharedRingKey;
    const run = async () => {
      if (!this.#state.storage) return;
      if (snapshot) await this.#state.storage.put(STORAGE_KEY_STATE, snapshot);
      await this.#state.storage.put(STORAGE_KEY_SHARED_RING, { ringKey });
    };
    this.#persistChain = this.#persistChain.then(run, run);
  }

  async #flushPersist(): Promise<void> {
    await this.#persistChain;
  }
}
