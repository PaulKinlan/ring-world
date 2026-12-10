// Lightweight build metadata helper (`apps/web/src/build-info.ts`, #5333):
// Publishes the build-time commit SHA onto `document.documentElement.dataset` so the bare-`/`
// `?` Help & Controls modal can link directly to the exact hosted commit with zero extra
// runtime coupling or cold-boot network overhead.

export const GITHUB_COMMIT_BASE_URL = 'https://github.com/PaulKinlan/ring-world/commit/';
export const DEFAULT_HEALTH_URL = '/health';

const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

export interface WebBuildInfo {
  readonly buildId: string;
  readonly commit: string;
  readonly shortCommit: string;
  readonly commitUrl: string;
  readonly healthUrl: string;
  readonly builtAt: string;
}

/** Validates and lowercases a 7–40 character hex git commit SHA (returns `''` otherwise). */
export function normalizeCommitSha(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/-dirty$/i, '');
  return COMMIT_SHA_RE.test(trimmed) ? trimmed.toLowerCase() : '';
}

/** Builds a safe GitHub commit URL for a validated commit SHA (or `''` when unavailable). */
export function buildCommitUrl(sha: string): string {
  const clean = normalizeCommitSha(sha);
  return clean ? `${GITHUB_COMMIT_BASE_URL}${clean}` : '';
}

/** Resolves build metadata from Vite `import.meta.env` defines cleanly. */
export function resolveWebBuildInfo(
  env: {
    readonly ARCWARD_BUILD?: string;
    readonly ARCWARD_BUILD_COMMIT?: string;
    readonly ARCWARD_BUILD_TIME?: string;
  } = (import.meta as { env?: Record<string, string | undefined> }).env ?? {},
): WebBuildInfo {
  const buildId =
    typeof env.ARCWARD_BUILD === 'string' && env.ARCWARD_BUILD.trim()
      ? env.ARCWARD_BUILD.trim()
      : 'dev';
  const commit = normalizeCommitSha(env.ARCWARD_BUILD_COMMIT) || normalizeCommitSha(buildId);
  const shortCommit = commit ? commit.slice(0, 7) : buildId;
  const commitUrl = buildCommitUrl(commit);
  const builtAt =
    typeof env.ARCWARD_BUILD_TIME === 'string' && env.ARCWARD_BUILD_TIME.trim()
      ? env.ARCWARD_BUILD_TIME.trim()
      : '';
  return {
    buildId,
    commit,
    shortCommit,
    commitUrl,
    healthUrl: DEFAULT_HEALTH_URL,
    builtAt,
  };
}

/** Publishes resolved build metadata onto `doc.documentElement.dataset` for `@arcward/ui`'s Help modal. */
export function publishBuildInfoToDocument(
  doc: Document | null | undefined,
  info: WebBuildInfo = resolveWebBuildInfo(),
): WebBuildInfo {
  const ds = doc?.documentElement?.dataset;
  if (ds) {
    if (info.commit) ds.awBuildCommit = info.commit;
    if (info.shortCommit) ds.awBuildShort = info.shortCommit;
    if (info.commitUrl) ds.awBuildCommitUrl = info.commitUrl;
    if (info.builtAt) ds.awBuildTime = info.builtAt;
    ds.awBuildHealthUrl = info.healthUrl;
  }
  return info;
}
