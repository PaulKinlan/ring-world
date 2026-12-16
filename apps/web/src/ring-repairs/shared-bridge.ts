// Authoritative `/w/` shared ring-repairs HTTP + SSE bridge (`#6768`, Refs `#6500`, `#6487`):
//   - Hydrates `@arcward/sim`'s `RingRepairLog` strictly from `/_/w/:ringKey/repairs` (zero `localStorage` on `/w/`).
//   - Sends canonical `x-arcward-ring-spec` proof header on GET snapshot, SSE stream, and POST work ops.
//   - Submits strictly closed `{ clientOpId, stepIndex, amount, playerPos }` work ops with bounded idempotent retries.
//   - Handles `401 invalid_identity`, `403 read_only` (ring-scoped grants, `#6771`), `409 step_conflict` /
//     `already_repaired`, `422 outside_site`, `429` work cap vs `rate_limited`, and per-ring Durable Object
//     SSE (`snapshot`, `repairProgress`, `repairComplete`) fanned out across isolates, with abortable teardown.
import type { RingFault, RingFaultId, RingPos, RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import {
  createRingRepairLog,
  RING_REPAIR_SNAPSHOT_VERSION,
  type RingRepairLog,
  type RingRepairSnapshot,
  type RingRepairSnapshotEntry,
} from '@arcward/sim';
import { describeRingFaults, type RingFaultDetail, ringContext } from '@arcward/worldgen';
import { jsonHeadersWithRingSpec, sharedWorldRing } from '../shared-world/ring-spec-header.ts';
import { type RepairCompletionNotice, repairSegmentIndices } from './model.ts';
import {
  defaultSleep,
  normalizeOrigin,
  type ParsedSseEvent,
  parseHeaderRetryAfterS,
  runSharedRepairsSseLoop,
  type SharedFaultProgressPayload,
  type SharedRepairAccessMode,
  type SharedRepairBridge,
  type SharedRepairBridgeOptions,
  type SharedRepairsDocumentPayload,
  type SharedWorkAcceptedResponse,
  type SharedWorkRejectedResponse,
  type SharedWorkStepOutcome,
  safeJsonParse,
} from './shared-bridge-sse.ts';
import { createSharedControllerView, isValidSharedRingPos } from './shared-bridge-view.ts';

export type {
  SharedFaultProgressPayload,
  SharedRepairAccessMode,
  SharedRepairBridge,
  SharedRepairBridgeOptions,
  SharedRepairCompleteEventPayload,
  SharedRepairsDocumentPayload,
  SharedWorkAcceptedResponse,
  SharedWorkRejectedResponse,
  SharedWorkStepOutcome,
} from './shared-bridge-sse.ts';

const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [120, 320];
const DEFAULT_RECONNECT_DELAY_MS = 1_500;
const OP_ID_PATTERN = /^[A-Za-z0-9_:-]{1,64}$/;

export function createSharedRepairBridge(
  spec: RingSpec,
  options: SharedRepairBridgeOptions = {},
): SharedRepairBridge {
  const specProof = sharedWorldRing(spec);
  const key = specProof?.ringKey ?? ringKey(spec);
  const specHeader = specProof?.specHeader;
  const ctx = options.contextFor ? options.contextFor(spec) : ringContext(spec);
  const details = describeRingFaults(ctx);
  const detailById = new Map<RingFaultId, RingFaultDetail>();
  const faults: RingFault[] = [];
  for (let i = 0; i < details.length; i++) {
    const d = details[i];
    if (!d) continue;
    detailById.set(d.fault.id, d);
    faults.push(d.fault);
  }

  const log: RingRepairLog = createRingRepairLog(key, spec, faults);
  const listeners = new Set<(notice: RepairCompletionNotice) => void>();
  const emittedCompletions = new Set<RingFaultId>();
  const authoritativeWork = new Map<RingFaultId, { workDone: number; completed: boolean }>();
  for (const f of faults) authoritativeWork.set(f.id, { workDone: 0, completed: false });

  const origin = normalizeOrigin(options.origin);
  const fetchFn: typeof fetch = options.fetchFn ?? globalThis.fetch.bind(globalThis);
  const sleepFn = options.sleepFn ?? defaultSleep;
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const reconnectDelayMs = Math.max(25, options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS);
  const basePath = `${origin}/_/w/${encodeURIComponent(key)}/repairs`;
  const abortAll = new AbortController();

  let destroyed = false;
  let mode: SharedRepairAccessMode = specHeader ? 'connecting' : 'unavailable';
  let connected = false;
  let lastSeq = 0;
  let statusText: string | null = null;
  let opCounter = 0;
  let streamStarted = false;
  const inFlightFaults = new Set<RingFaultId>();
  const pendingOps = new Map<string, string>();

  const nextClientOpId = (faultId: RingFaultId, stepIndex: number): string => {
    opCounter += 1;
    const custom = options.makeClientOpId?.(faultId, stepIndex);
    if (custom && OP_ID_PATTERN.test(custom)) return custom;
    return `op_${faultId}_s${stepIndex}_${opCounter}_${Math.floor(Math.random() * 1e6).toString(36)}`.slice(
      0,
      64,
    );
  };

  const syncLogFromState = (emitLiveCompletions: boolean): void => {
    const prevCompleted = new Set<RingFaultId>();
    for (const f of faults) {
      if (log.repairState(f.id)?.completed) prevCompleted.add(f.id);
    }

    const entries: RingRepairSnapshotEntry[] = [];
    const repaired: RingFaultId[] = [];
    for (const f of faults) {
      const state = authoritativeWork.get(f.id);
      if (!state) continue;
      const st = log.repairState(f.id);
      const workPerStep = Math.max(1, st?.workPerStep ?? 4);
      const workDone = state.completed
        ? f.workNeeded
        : Math.min(f.workNeeded, Math.max(0, state.workDone));
      const stepsCompleted = state.completed
        ? Math.ceil(f.workNeeded / workPerStep)
        : Math.floor(workDone / workPerStep);
      if (state.completed) repaired.push(f.id);
      if (workDone > 0 || stepsCompleted > 0 || state.completed) {
        entries.push({
          faultId: f.id,
          workDone,
          stepsCompleted,
          lastActionS: null,
          completedAtS: state.completed ? 0 : null,
        });
      }
    }

    const snap: RingRepairSnapshot = {
      version: RING_REPAIR_SNAPSHOT_VERSION,
      ringKey: key,
      repaired,
      entries,
    };
    log.importSnapshot(snap);

    for (const id of repaired) {
      if (!emitLiveCompletions) {
        emittedCompletions.add(id);
        continue;
      }
      if (!prevCompleted.has(id) && !emittedCompletions.has(id)) {
        emittedCompletions.add(id);
        const detail = detailById.get(id);
        if (!detail) continue;
        const notice: RepairCompletionNotice = {
          fault: detail.fault,
          detail,
          artificialMask: log.artificialRepairedMask(),
          segmentIndices: repairSegmentIndices(detail.fault),
          lightOptions: log.lightFaultOptions(),
        };
        for (const fn of listeners) fn(notice);
      }
    }
  };

  const applyServerFaults = (
    serverFaults: readonly SharedFaultProgressPayload[] | undefined,
    serverRepaired: readonly string[],
    emitLiveCompletions: boolean,
  ): boolean => {
    let changed = false;
    const repairedSet = new Set(serverRepaired);
    if (Array.isArray(serverFaults)) {
      for (const item of serverFaults) {
        if (!item || typeof item.id !== 'string') continue;
        const cur = authoritativeWork.get(item.id);
        const detail = detailById.get(item.id);
        if (!cur || !detail) continue;
        const nextCompleted = Boolean(item.completed) || repairedSet.has(item.id);
        const nextWorkDone = nextCompleted
          ? detail.fault.workNeeded
          : Math.max(cur.workDone, Math.min(detail.fault.workNeeded, Number(item.workDone) || 0));
        if (nextCompleted !== cur.completed || nextWorkDone > cur.workDone) {
          authoritativeWork.set(item.id, {
            workDone: nextWorkDone,
            completed: cur.completed || nextCompleted,
          });
          changed = true;
        }
      }
    }
    for (const id of repairedSet) {
      const cur = authoritativeWork.get(id);
      const detail = detailById.get(id);
      if (!cur || !detail || cur.completed) continue;
      authoritativeWork.set(id, { workDone: detail.fault.workNeeded, completed: true });
      changed = true;
    }
    if (changed || !emitLiveCompletions) {
      syncLogFromState(emitLiveCompletions);
      options.onStateChange?.();
    }
    return changed;
  };

  const applySingleProgress = (
    faultId: RingFaultId,
    workDone: number,
    completed: boolean,
    repairedList: readonly string[] | undefined,
    emitLiveCompletions: boolean,
  ): void => {
    const detail = detailById.get(faultId);
    const cur = authoritativeWork.get(faultId);
    if (detail && cur) {
      const nextCompleted = cur.completed || completed;
      const clamped = nextCompleted
        ? detail.fault.workNeeded
        : Math.max(cur.workDone, Math.min(detail.fault.workNeeded, Number(workDone) || 0));
      authoritativeWork.set(faultId, { workDone: clamped, completed: nextCompleted });
    }
    if (Array.isArray(repairedList)) {
      for (const id of repairedList) {
        const c = authoritativeWork.get(id);
        const d = detailById.get(id);
        if (c && d && !c.completed) {
          authoritativeWork.set(id, { workDone: d.fault.workNeeded, completed: true });
        }
      }
    }
    syncLogFromState(emitLiveCompletions);
    options.onStateChange?.();
  };

  const handleSsePayload = (ev: ParsedSseEvent): void => {
    if (ev.id !== null && ev.id > lastSeq) lastSeq = ev.id;
    const parsed = safeJsonParse(ev.data);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.ringKey === 'string' && rec.ringKey !== key) return;

    if (ev.event === 'snapshot') {
      const seq = Number(rec.latestSeq);
      if (Number.isSafeInteger(seq) && seq > lastSeq) lastSeq = seq;
      const repaired = Array.isArray(rec.repaired) ? (rec.repaired as string[]) : [];
      const faultRows = Array.isArray(rec.faults)
        ? (rec.faults as SharedFaultProgressPayload[])
        : undefined;
      applyServerFaults(faultRows, repaired, connected);
      return;
    }

    if (ev.event === 'repairProgress') {
      const faultId = typeof rec.faultId === 'string' ? rec.faultId : '';
      const workDone = Number(rec.workDone);
      const detail = faultId ? detailById.get(faultId) : undefined;
      if (!detail || !Number.isFinite(workDone)) return;
      applySingleProgress(faultId, workDone, workDone >= detail.fault.workNeeded, undefined, true);
      return;
    }

    if (ev.event === 'repairComplete') {
      const seq = Number(rec.seq);
      if (Number.isSafeInteger(seq) && seq > lastSeq) lastSeq = seq;
      const faultId = typeof rec.faultId === 'string' ? rec.faultId : '';
      const repaired = Array.isArray(rec.repaired) ? (rec.repaired as string[]) : [];
      const detail = faultId ? detailById.get(faultId) : undefined;
      if (detail) applySingleProgress(faultId, detail.fault.workNeeded, true, repaired, true);
      else if (repaired.length > 0) applyServerFaults(undefined, repaired, true);
    }
  };

  const fetchSnapshotDoc = async (
    emitLiveCompletions: boolean,
  ): Promise<SharedRepairsDocumentPayload | null> => {
    if (destroyed || !specHeader) return null;
    try {
      const headers = jsonHeadersWithRingSpec(specHeader);
      delete headers['Content-Type'];
      const res = await fetchFn(basePath, {
        method: 'GET',
        headers,
        credentials: 'same-origin',
        signal: abortAll.signal,
      });
      if (!res.ok) return null;
      const parsed = (await res.json()) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const doc = parsed as SharedRepairsDocumentPayload;
      if (doc.ring?.ringKey !== key || !Array.isArray(doc.repaired)) return null;
      if (Number.isSafeInteger(doc.latestSeq) && doc.latestSeq > lastSeq) lastSeq = doc.latestSeq;
      applyServerFaults(doc.faults, doc.repaired, emitLiveCompletions);
      return doc;
    } catch {
      return null;
    }
  };

  const failStep = (
    faultId: RingFaultId,
    status: number,
    code: SharedWorkStepOutcome['code'],
    message: string,
    retryAfterS?: number,
  ): SharedWorkStepOutcome => {
    const st = log.repairState(faultId);
    return {
      ok: false,
      status,
      faultId,
      code,
      message,
      workDone: st?.workDone ?? 0,
      workNeeded: st?.workNeeded ?? 0,
      completed: st?.completed ?? false,
      ...(retryAfterS !== undefined ? { retryAfterS } : {}),
    };
  };

  const controller = createSharedControllerView(spec, key, details, detailById, log, listeners);

  return {
    controller,
    ringKey: key,
    accessMode: () => mode,
    isConnected: () => connected && !destroyed,
    isReadOnly: () => mode === 'read-only',
    isWorkInFlight: (faultId) =>
      faultId !== undefined ? inFlightFaults.has(faultId) : inFlightFaults.size > 0,
    latestSeq: () => lastSeq,
    statusMessage: () => statusText,
    async connect() {
      if (destroyed || !specHeader) {
        mode = 'unavailable';
        statusText = 'Shared ring repairs unavailable — local writes disabled on /w/.';
        options.onStateChange?.();
        return false;
      }
      const doc = await fetchSnapshotDoc(false);
      if (!doc || destroyed) {
        if (!destroyed) {
          mode = 'unavailable';
          statusText = 'Shared ring repairs unavailable — local writes disabled on /w/.';
          options.onStateChange?.();
        }
        return false;
      }
      connected = true;
      if (mode === 'connecting' || mode === 'unavailable') mode = 'member';
      statusText = null;
      options.onStateChange?.();
      if (!streamStarted) {
        streamStarted = true;
        void runSharedRepairsSseLoop({
          basePath,
          specHeader,
          fetchFn,
          signal: abortAll.signal,
          reconnectDelayMs,
          sleepFn,
          getSinceSeq: () => lastSeq,
          onEvent: handleSsePayload,
        });
      }
      return true;
    },
    async refreshSnapshot() {
      if (!connected || destroyed) return false;
      return (await fetchSnapshotDoc(true)) !== null;
    },
    async submitWorkStep(faultId, playerPos) {
      if (destroyed || !connected || !specHeader) {
        return failStep(
          faultId,
          0,
          'not_connected',
          'Shared ring repairs not connected — local edits disabled on /w/.',
        );
      }
      if (mode === 'read-only') {
        return failStep(
          faultId,
          403,
          'read_only',
          'Read-only shared visit — repair membership required to submit steps.',
        );
      }
      const st = log.repairState(faultId);
      if (!st) return failStep(faultId, 400, 'invalid_request', 'That fault is not on this ring.');
      if (st.completed) {
        return failStep(faultId, 409, 'already_repaired', 'This fault is already repaired.');
      }
      if (!isValidSharedRingPos(playerPos)) {
        return failStep(faultId, 400, 'invalid_request', 'Invalid player position.');
      }

      const workPerStep = Math.max(1, st.workPerStep);
      const stepIndex = Math.floor(st.workDone / workPerStep);
      const amount = Math.min(workPerStep, Math.max(1, st.workNeeded - stepIndex * workPerStep));
      const opKey = `${faultId}:${stepIndex}`;
      const clientOpId = pendingOps.get(opKey) ?? nextClientOpId(faultId, stepIndex);
      pendingOps.set(opKey, clientOpId);
      const cleanPos: RingPos = {
        ts0: playerPos.ts0,
        s: playerPos.s,
        u: playerPos.u,
        h: playerPos.h,
      };

      inFlightFaults.add(faultId);
      options.onStateChange?.();
      try {
        const workUrl = `${basePath}/${encodeURIComponent(faultId)}/work`;
        const maxAttempts = 1 + retryDelaysMs.length;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          let res: Response;
          try {
            res = await fetchFn(workUrl, {
              method: 'POST',
              headers: jsonHeadersWithRingSpec(specHeader),
              credentials: 'same-origin',
              body: JSON.stringify({ clientOpId, stepIndex, amount, playerPos: cleanPos }),
              signal: abortAll.signal,
            });
          } catch {
            if (destroyed || abortAll.signal.aborted) {
              return failStep(faultId, 0, 'network_error', 'Shared repair request cancelled.');
            }
            if (attempt + 1 < maxAttempts) {
              await sleepFn(retryDelaysMs[attempt] ?? 0, abortAll.signal);
              continue;
            }
            return failStep(
              faultId,
              0,
              'network_error',
              'Could not reach shared collector — progress not saved.',
            );
          }

          if (res.status >= 500) {
            if (attempt + 1 < maxAttempts && !destroyed && !abortAll.signal.aborted) {
              await sleepFn(retryDelaysMs[attempt] ?? 0, abortAll.signal);
              continue;
            }
            return failStep(
              faultId,
              res.status,
              'network_error',
              'Shared collector unavailable — progress not saved.',
            );
          }

          const rawBody = (await res.json().catch(() => null)) as
            | SharedWorkAcceptedResponse
            | SharedWorkRejectedResponse
            | null;

          if (res.ok && rawBody && rawBody.ok === true) {
            pendingOps.delete(opKey);
            const replayed = res.status === 200 || rawBody.workAdded === 0;
            if (rawBody.notice?.seq && rawBody.notice.seq > lastSeq) lastSeq = rawBody.notice.seq;
            applySingleProgress(
              faultId,
              rawBody.workDone,
              Boolean(rawBody.completed),
              rawBody.repaired,
              true,
            );
            const label = rawBody.completed
              ? 'Fault repair complete!'
              : `${Math.round(rawBody.workDone)}/${Math.round(rawBody.workNeeded)} work completed.`;
            return {
              ok: true,
              status: res.status,
              faultId,
              code: replayed ? 'replayed' : 'accepted',
              message: label,
              workDone: rawBody.workDone,
              workNeeded: rawBody.workNeeded,
              completed: Boolean(rawBody.completed),
              replayed,
            };
          }

          pendingOps.delete(opKey);
          const code = rawBody && 'code' in rawBody ? rawBody.code : undefined;

          // `#6771`: a tampered / unverifiable identity cookie is rejected before the grant check.
          // Not a membership verdict, so do not latch read-only; a reload re-issues the cookie.
          if (res.status === 401 || code === 'invalid_identity') {
            return failStep(
              faultId,
              401,
              'identity_invalid',
              'Shared identity could not be verified — reload the page to rejoin this ring.',
            );
          }

          if (res.status === 403 || code === 'read_only') {
            mode = 'read-only';
            statusText = 'Read-only shared visit — repair membership required to submit steps.';
            options.onStateChange?.();
            return failStep(faultId, 403, 'read_only', statusText);
          }

          if (res.status === 409) {
            if (code === 'already_repaired') {
              const repaired =
                rawBody && 'repaired' in rawBody && Array.isArray(rawBody.repaired)
                  ? rawBody.repaired
                  : undefined;
              applySingleProgress(faultId, st.workNeeded, true, repaired, true);
              return failStep(
                faultId,
                409,
                'already_repaired',
                'This fault is already permanently repaired.',
              );
            }
            await fetchSnapshotDoc(true);
            return failStep(
              faultId,
              409,
              code === 'op_conflict' ? 'op_conflict' : 'step_conflict',
              'Another builder advanced this circuit — progress refreshed.',
            );
          }

          if (res.status === 422 || code === 'outside_site') {
            return failStep(
              faultId,
              422,
              'outside_site',
              'Move closer to the Water House doorway threshold (outside site bounds).',
            );
          }

          if (res.status === 429 || code === 'work_cap_exceeded' || code === 'rate_limited') {
            // `#6771` distinguishes the per-fault hourly work cap (`work_cap_exceeded`) from the
            // edge per-identity / per-IP request limiter (`rate_limited`, `Retry-After: 60`).
            const rateLimited = code === 'rate_limited';
            const retryAfterS =
              (rawBody && 'retryAfterS' in rawBody ? rawBody.retryAfterS : undefined) ??
              parseHeaderRetryAfterS(res);
            const hasWait = typeof retryAfterS === 'number' && Number.isFinite(retryAfterS);
            const waitS = hasWait ? Math.max(1, Math.ceil(retryAfterS)) : 0;
            const waitText = rateLimited
              ? hasWait
                ? `Too many shared repair requests — try again in ${waitS} s.`
                : 'Too many shared repair requests — try again shortly.'
              : hasWait
                ? `Hourly shared repair limit reached — try again in ${waitS} s.`
                : 'Hourly shared repair limit reached — try again shortly.';
            return failStep(
              faultId,
              429,
              rateLimited ? 'rate_limited' : 'work_cap_exceeded',
              waitText,
              retryAfterS,
            );
          }

          return failStep(
            faultId,
            res.status,
            'invalid_request',
            (rawBody && 'error' in rawBody && rawBody.error) || 'Shared repair step rejected.',
          );
        }

        return failStep(
          faultId,
          0,
          'network_error',
          'Could not reach shared collector — progress not saved.',
        );
      } finally {
        inFlightFaults.delete(faultId);
        options.onStateChange?.();
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      abortAll.abort();
      listeners.clear();
      pendingOps.clear();
      inFlightFaults.clear();
    },
  };
}
