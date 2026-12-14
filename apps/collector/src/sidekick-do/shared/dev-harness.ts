// Ephemeral Miniflare / workerd harness pairing SidekickDO with a SQLite-backed
// RegionShardDO + SharedEdit endpoint for two-client E2E tests (#4880).
import type { Env } from '../../env.ts';
import { issueAgentToken } from '../../identity/agent.ts';
import { pushAgentPoseToShard } from '../../presence-do/agent-bridge.ts';
import { RegionShardDO } from '../../presence-do/region-shard-do.ts';
import {
  type DoStateLike,
  type DoWebSocketLike,
  regionShardDoId,
} from '../../presence-do/types.ts';
import { queryChunkEdits } from '../../shared-edits/store.ts';
import { verifySidekickOwnerRequest } from '../auth.ts';
import { noStoreJson, readJsonObjectBody } from '../http.ts';
import { handleSidekickDoRequest, isSidekickDoPath } from '../route.ts';
import { SidekickDO as BaseSidekickDO } from '../sidekick-do.ts';
import type { SidekickDoStateLike, SidekickRecordedOp } from '../types.ts';
import { deriveSidekickAgentAuthorId } from './adapter.ts';
import {
  createSidekickSharedShardEndpoint,
  rollbackSidekickAuthorEdits,
  submitSidekickSharedJobOps,
} from './bridge.ts';
import { INTERNAL_AGENT_EDIT_PATH } from './types.ts';

type SharedHarnessEnv = Env & {
  readonly SIDEKICK_DO: DurableObjectNamespace;
  readonly REGION_SHARD_DO: DurableObjectNamespace;
  readonly SIDEKICK_TEST_ALARM_INTERVAL_MS?: string;
};

/** Test-only subclass allowing worker tests to shorten alarm cadence without altering prod defaults. */
export class SidekickDO extends BaseSidekickDO {
  constructor(state: SidekickDoStateLike, env: SharedHarnessEnv) {
    const raw = Number(env.SIDEKICK_TEST_ALARM_INTERVAL_MS);
    super(state, Number.isFinite(raw) && raw > 0 ? { env, alarmIntervalMs: raw } : env);
  }
}

const SHARED_EDITS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS shared_edit_ops (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  ring_key     TEXT    NOT NULL,
  chunk_x      INTEGER NOT NULL,
  chunk_y      INTEGER NOT NULL,
  chunk_z      INTEGER NOT NULL,
  rs           INTEGER NOT NULL,
  ru           INTEGER NOT NULL,
  kind         TEXT    NOT NULL CHECK (kind IN ('dig', 'build')),
  action       TEXT    NOT NULL CHECK (action IN ('carve', 'fill', 'flatten', 'place', 'remove')),
  entity_id    TEXT    NOT NULL,
  client_op_id TEXT    NOT NULL,
  author_id    TEXT    NOT NULL,
  author_kind  TEXT    NOT NULL CHECK (author_kind IN ('human', 'agent')),
  sim_time_s   REAL    NOT NULL,
  created_at   INTEGER NOT NULL,
  hidden       INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  payload_json TEXT    NOT NULL,
  UNIQUE (ring_key, client_op_id)
);
CREATE TABLE IF NOT EXISTS shared_chunk_snapshots (
  ring_key      TEXT    NOT NULL,
  chunk_x       INTEGER NOT NULL,
  chunk_y       INTEGER NOT NULL,
  chunk_z       INTEGER NOT NULL,
  up_to_seq     INTEGER NOT NULL,
  op_count      INTEGER NOT NULL,
  snapshot_hash TEXT    NOT NULL,
  r2_key        TEXT,
  payload_json  TEXT    NOT NULL,
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (ring_key, chunk_x, chunk_y, chunk_z)
);
`;

interface WorkerdSqlLike {
  exec(sql: string, ...bindings: unknown[]): { toArray(): unknown[]; rowsWritten?: number };
}

type SqlDoState = DoStateLike & {
  readonly storage: NonNullable<DoStateLike['storage']> & { readonly sql: WorkerdSqlLike };
  blockConcurrencyWhile?<T>(cb: () => Promise<T>): Promise<T>;
};

function createSqlD1Adapter(sql: WorkerdSqlLike): D1Database {
  const wrap = (query: string, params: unknown[]): D1PreparedStatement =>
    ({
      bind(...next: unknown[]) {
        return wrap(query, next);
      },
      async first<T = unknown>() {
        const rows = sql.exec(query, ...params).toArray() as T[];
        return rows[0] ?? null;
      },
      async all<T = unknown>() {
        const results = sql.exec(query, ...params).toArray() as T[];
        return {
          results,
          success: true,
          meta: {
            changed_db: false,
            changes: 0,
            duration: 0,
            last_row_id: 0,
            rows_read: results.length,
            rows_written: 0,
            size_after: 0,
          },
        };
      },
      async run() {
        const cursor = sql.exec(query, ...params);
        const changes = Number(cursor.rowsWritten ?? 0);
        return {
          results: [],
          success: true,
          meta: {
            changed_db: changes > 0,
            changes,
            duration: 0,
            last_row_id: 0,
            rows_read: 0,
            rows_written: changes,
            size_after: 0,
          },
        };
      },
    }) as unknown as D1PreparedStatement;

  return { prepare: (q: string) => wrap(q, []) } as unknown as D1Database;
}

export class SharedEditRegionShardDO {
  readonly #presence: RegionShardDO;
  readonly #db: D1Database;
  readonly #sharedEndpoint: ReturnType<typeof createSidekickSharedShardEndpoint>;

  constructor(state: SqlDoState, env: Env) {
    state.storage.sql.exec(SHARED_EDITS_SCHEMA_SQL);
    this.#db = createSqlD1Adapter(state.storage.sql);
    this.#presence = new RegionShardDO(state, env);
    this.#sharedEndpoint = createSidekickSharedShardEndpoint({ db: this.#db, state });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === INTERNAL_AGENT_EDIT_PATH) return this.#sharedEndpoint.handleFetch(request);
    if (url.pathname.startsWith('/edits/')) {
      const segs = url.pathname.slice('/edits/'.length).split('/');
      const chunk = { chunkX: Number(segs[0]), chunkY: Number(segs[1]), chunkZ: Number(segs[2]) };
      const ringKey = url.searchParams.get('ringKey') ?? 'amber-hollow';
      const hideAgents = url.searchParams.get('hideAgents') === '1';
      return noStoreJson(await queryChunkEdits(this.#db, ringKey, chunk, { hideAgents }));
    }
    if (url.pathname === '/admin-rollback') {
      const body = await readJsonObjectBody(request);
      if (!body.ok) return body.response;
      const res = await rollbackSidekickAuthorEdits(
        this.#db,
        String(body.data.authorId ?? ''),
        typeof body.data.ringKey === 'string' ? body.data.ringKey : undefined,
        { isAdmin: body.data.isAdmin === true },
      );
      return noStoreJson(res, res.ok ? 200 : res.status);
    }
    return this.#presence.fetch(request);
  }

  webSocketMessage(
    ws: DoWebSocketLike,
    msg: string | ArrayBuffer | ArrayBufferView | unknown,
  ): void {
    this.#presence.webSocketMessage(ws, msg);
  }
  webSocketClose(ws: DoWebSocketLike, code?: number, reason?: string): void {
    this.#presence.webSocketClose(ws, code, reason);
  }
  webSocketError(ws: DoWebSocketLike): void {
    this.#presence.webSocketError(ws);
  }
  alarm(): Promise<void> {
    return this.#presence.alarm();
  }
}

type HarnessEnv = SharedHarnessEnv;

export default {
  async fetch(request: Request, env: HarnessEnv): Promise<Response> {
    const url = new URL(request.url);
    if (isSidekickDoPath(url.pathname)) {
      return handleSidekickDoRequest(request, env, { namespace: env.SIDEKICK_DO });
    }
    if (url.pathname === '/_/mcp/token') return issueAgentToken(request, env);

    const shardMatch = /^\/shard\/([^/]+)\/(-?\d+)\/(-?\d+)\/(.+)$/.exec(url.pathname);
    if (shardMatch) {
      const [, ringKey, rsStr, ruStr, tail] = shardMatch;
      const id = env.REGION_SHARD_DO.idFromName(`v1:${ringKey}:${rsStr}:${ruStr}`);
      const stub = env.REGION_SHARD_DO.get(id);
      const fwd = new URL(`https://region-shard.internal/${tail ?? ''}${url.search}`);
      if (tail?.startsWith('edits/')) fwd.searchParams.set('ringKey', ringKey ?? 'amber-hollow');
      return stub.fetch(new Request(fwd.toString(), request));
    }

    if (url.pathname === '/internal-test/submit-shared-job' && request.method === 'POST') {
      const auth = await verifySidekickOwnerRequest(request, env);
      if (!auth.ok) return noStoreJson(auth, auth.status);
      const body = await readJsonObjectBody(request);
      if (!body.ok) return body.response;
      const ringKey = String(body.data.ringKey ?? '');
      const circumferenceM = Number(body.data.circumferenceM ?? 262_144);
      const slot = (body.data.sidekick as string | number) ?? 1;
      const ops = (Array.isArray(body.data.ops) ? body.data.ops : []) as SidekickRecordedOp[];
      const authorId = deriveSidekickAgentAuthorId(auth.ownerId, slot);
      const result = await submitSidekickSharedJobOps({
        ctx: {
          worldScope: 'shared',
          ringKey,
          circumferenceM,
          ownerId: auth.ownerId,
          expectedOwnerId: auth.ownerId,
          sidekick: slot,
          lease: { holder: 'server', ownerId: auth.ownerId, version: 1 },
          expectedLeaseVersion: 1,
        },
        ops,
        resolveShard: (doId) => env.REGION_SHARD_DO.get(env.REGION_SHARD_DO.idFromName(doId)),
      });
      if (result.ok && authorId && ops[0]?.op.centre) {
        const rs = result.lastResult?.ok ? result.lastResult.rs : 0;
        const ru = result.lastResult?.ok ? result.lastResult.ru : 0;
        const shardStub = env.REGION_SHARD_DO.get(
          env.REGION_SHARD_DO.idFromName(regionShardDoId(ringKey, rs, ru, circumferenceM)),
        );
        await pushAgentPoseToShard(shardStub, {
          authorId,
          form: 'flycycle',
          pos: ops[0].op.centre,
          yawRad: 0,
          pitchRad: 0,
          circumferenceM,
        });
      }
      return noStoreJson(
        result,
        result.ok
          ? 200
          : result.lastResult && !result.lastResult.ok
            ? result.lastResult.status
            : 400,
      );
    }
    return new Response('not found', { status: 404 });
  },
};
