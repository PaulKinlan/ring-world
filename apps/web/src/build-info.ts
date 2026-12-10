// Lightweight build metadata helper (`apps/web/src/build-info.ts`, #5333):
// Publishes the build-time commit SHA onto `document.documentElement.dataset` so the bare-`/`
// `?` Help & Controls modal can link directly to the exact hosted commit with zero extra
// runtime coupling or cold-boot network overhead.

export const GITHUB_COMMIT_BASE_URL = 'https://github.com/PaulKinlan/ring-world/commit/';
export const DEFAULT_HEALTH_URL = '/health';
export const MAX_BUILD_META_CHARS = 64;

const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

function sanitizeBuildMeta(raw: unknown, maxLen = MAX_BUILD_META_CHARS): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out.trim();
}

function isSafeHealthPath(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 128) return false;
  if (!raw.startsWith('/') || raw.startsWith('//')) return false;
  return sanitizeBuildMeta(raw, 128) === raw;
}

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
  const rec =
    env && typeof env === 'object' && !Array.isArray(env)
      ? (env as Record<string, unknown>)
      : ({} as Record<string, unknown>);
  const rawBuild = Object.hasOwn(rec, 'ARCWARD_BUILD') ? rec.ARCWARD_BUILD : undefined;
  const rawCommit = Object.hasOwn(rec, 'ARCWARD_BUILD_COMMIT')
    ? rec.ARCWARD_BUILD_COMMIT
    : undefined;
  const rawTime = Object.hasOwn(rec, 'ARCWARD_BUILD_TIME') ? rec.ARCWARD_BUILD_TIME : undefined;

  const cleanBuild = sanitizeBuildMeta(rawBuild);
  const buildId = cleanBuild.length > 0 ? cleanBuild : 'dev';
  const commit = normalizeCommitSha(rawCommit) || normalizeCommitSha(buildId);
  const shortCommit = commit ? commit.slice(0, 7) : buildId;
  const commitUrl = buildCommitUrl(commit);
  const builtAt = sanitizeBuildMeta(rawTime);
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
  const safeInfo = info && typeof info === 'object' ? info : resolveWebBuildInfo({});
  let ds: DOMStringMap | undefined;
  try {
    ds = doc?.documentElement?.dataset;
  } catch {
    ds = undefined;
  }
  if (ds) {
    try {
      const commit = normalizeCommitSha(safeInfo.commit);
      const shortCommit = sanitizeBuildMeta(safeInfo.shortCommit);
      const commitUrl =
        typeof safeInfo.commitUrl === 'string' &&
        safeInfo.commitUrl.startsWith(GITHUB_COMMIT_BASE_URL) &&
        normalizeCommitSha(safeInfo.commitUrl.slice(GITHUB_COMMIT_BASE_URL.length)) !== ''
          ? safeInfo.commitUrl
          : buildCommitUrl(commit);
      const builtAt = sanitizeBuildMeta(safeInfo.builtAt);
      const healthUrl = isSafeHealthPath(safeInfo.healthUrl)
        ? safeInfo.healthUrl
        : DEFAULT_HEALTH_URL;
      if (commit) ds.awBuildCommit = commit;
      if (shortCommit) ds.awBuildShort = shortCommit;
      if (commitUrl) ds.awBuildCommitUrl = commitUrl;
      if (builtAt) ds.awBuildTime = builtAt;
      ds.awBuildHealthUrl = healthUrl;
    } catch {
      // Ignore read-only/frozen dataset errors in restricted DOM stubs.
    }
  }
  return safeInfo;
}
