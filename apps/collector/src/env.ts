/** Bindings and vars declared in wrangler.jsonc. */
export interface Env {
  ASSETS: Fetcher;
  OBS_DB: D1Database;
  /** Optional dedicated D1 database for `/_/w/` shared-world ops; falls back to `OBS_DB`. */
  WORLD_DB?: D1Database;
  OBS_AE?: AnalyticsEngineDataset;
  /** `enforce` sends COOP/COEP; `report-only` sends their -Report-Only forms. */
  ISOLATION_MODE: 'enforce' | 'report-only';
  ENV: 'dev' | 'preview' | 'prod';
  /** Production only: the preview database, read by the admin dashboard. */
  OBS_DB_PREVIEW?: D1Database;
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
  /** Optional deployed commit SHA overrides read by `GET /health` (falls back to `/__build-meta.json`). */
  BUILD_COMMIT_SHA?: string;
  BUILD_BRANCH?: string;
  BUILD_BUILT_AT?: string;
  WORKERS_CI_COMMIT_SHA?: string;
  CF_PAGES_COMMIT_SHA?: string;
  GITHUB_SHA?: string;
}
