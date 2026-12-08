/** Bindings and vars declared in wrangler.jsonc. */
export interface Env {
  ASSETS: Fetcher;
  OBS_DB: D1Database;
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
}
