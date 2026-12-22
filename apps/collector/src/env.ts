/** Minimal structural subset of Cloudflare Workers `R2ObjectBody` used for Echo-Stone audio reads. */
export interface R2ObjectBody {
  readonly key?: string;
  readonly size?: number;
  readonly httpMetadata?: { readonly contentType?: string };
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** Minimal structural subset of Cloudflare Workers `R2PutOptions` used for Echo-Stone audio writes. */
export interface R2PutOptions {
  readonly httpMetadata?: { readonly contentType?: string };
}

/** Minimal structural subset of Cloudflare Workers `R2Bucket` (keeps `cloudflare-bindings.d.ts` minimal). */
export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string | Blob | null,
    options?: R2PutOptions,
  ): Promise<unknown>;
}

/** Bindings and vars declared in wrangler.jsonc. */
export interface Env {
  ASSETS: Fetcher;
  OBS_DB: D1Database;
  /** Optional dedicated D1 database for raw telemetry (`spans`, `events`, `hists`, `counts`, `reports`, `errors`, `perf_runs`); falls back to `OBS_DB`. */
  TELEMETRY_DB?: D1Database;
  /** Optional dedicated D1 database for `/_/w/` shared-world, moderation, and push ops; falls back to `OBS_DB`. */
  WORLD_DB?: D1Database;
  /** Private blueprint versions only. No public URL or inline D1 fallback. */
  BLUEPRINTS_BUCKET?: R2Bucket & { delete(key: string): Promise<void> };
  /** Optional R2 bucket for shared-world Echo-Stone audio clips; falls back to D1 `echo_stone_audio.blob`. */
  ECHO_AUDIO_BUCKET?: R2Bucket;
  /** Optional R2 bucket for Ring of the Day offered postcards; falls back to D1 `day_atlas_postcard_blobs.blob`. */
  DAY_POSTCARDS_BUCKET?: R2Bucket;
  /** Optional Durable Object namespace owning Level-5 (`2,048 m`) live-presence WebSocket shards (`#5490`). */
  REGION_SHARD_DO?: DurableObjectNamespace;
  /** Optional Durable Object namespace owning per-ring coarse presence & `/presence/ws` (`#5490`). */
  RING_PRESENCE_DO?: DurableObjectNamespace;
  /** One repair stream and work coordinator per canonical ring. */
  RING_REPAIRS_DO?: DurableObjectNamespace;
  /** Operator-only JSON role map keyed by hashRepairIdentity(ringKey, playerId). */
  RING_REPAIR_GRANTS?: string;
  /** Worker secret signing server-issued anonymous player identity cookies (`arcward_id`, Threat Model 40 §6, #4859). */
  IDENTITY_SECRET?: string;
  /** Optional Worker secret for hosted sidekick builds. Without it signed requests get 503. */
  BUILD_BRAIN_API_KEY?: string;
  OBS_AE?: AnalyticsEngineDataset;
  /** Workers Rate Limiting bindings shared across isolates (`wrangler.jsonc` `ratelimits`). */
  RL_WORLD_WRITE_ID?: RateLimit;
  RL_WORLD_WRITE_IP?: RateLimit;
  RL_TELEMETRY_ID?: RateLimit;
  RL_TELEMETRY_IP?: RateLimit;
  RL_MCP_READ_ID?: RateLimit;
  RL_MCP_READ_IP?: RateLimit;
  /** `enforce` sends COOP/COEP; `report-only` sends their -Report-Only forms. */
  ISOLATION_MODE: 'enforce' | 'report-only';
  /** Document CSP rollout is independent of cross-origin isolation. */
  CSP_MODE?: 'enforce' | 'report-only';
  ENV: 'dev' | 'preview' | 'prod';
  /** Production only: the preview database, read by the admin dashboard. */
  OBS_DB_PREVIEW?: D1Database;
  /** Production only: optional dedicated preview telemetry database (`?db=preview`). */
  TELEMETRY_DB_PREVIEW?: D1Database;
  /** Cloudflare Access team domain guarding /admin, e.g. `team.cloudflareaccess.com`. */
  ACCESS_TEAM_DOMAIN?: string;
  /** Audience tag of the Access application guarding /admin. */
  ACCESS_AUD?: string;
  /** Cloudflare account id for Analytics Engine SQL API reads on production `/admin/api`. */
  CF_ACCOUNT_ID?: string;
  /** Read-only API token (`Account Analytics: Read`) stored as a Worker secret. */
  AE_API_TOKEN?: string;
  /** Workers Analytics Engine dataset queried in production (`arcward_obs`). */
  AE_DATASET?: string;
  /** Optional comma-separated Bearer tokens guarding `POST /mcp` Remote Headless MCP tool calls. */
  MCP_API_TOKENS?: string;
  /**
   * Bootstrap keys for POST /_/mcp/token only. Never valid as write capabilities.
   */
  MCP_WRITE_TOKENS?: string;
  /** Comma-separated server agent ids denied issuance and use. */
  MCP_REVOKED_AGENTS?: string;
  /**
   * The Web Push signing key (VAPID): a P-256 private key as JWK text. Worker secret, set
   * through the Cloudflare connector, never in the repo. Unset means nothing is sent and
   * `GET /_/push/key` answers 503 (task collector-push-schedule, #4906).
   */
  PUSH_VAPID_PRIVATE_KEY?: string;
  /** Optional `https://` contact URL sent to push services; defaults to `https://arcward.app`. */
  PUSH_VAPID_SUBJECT?: string;
  /** Optional deployed commit SHA overrides read by `GET /health` (falls back to `/__build-meta.json`). */
  BUILD_COMMIT_SHA?: string;
  BUILD_BRANCH?: string;
  BUILD_BUILT_AT?: string;
  WORKERS_CI_COMMIT_SHA?: string;
  CF_PAGES_COMMIT_SHA?: string;
  GITHUB_SHA?: string;
}
