// Evidence upload helper (#5306): hosts review screenshots/videos outside git via
// Cloudflare R2 (`wrangler r2 object put`), GitHub Release assets (`gh release upload`),
// or GitHub PR attachment guidance, and prints ready-to-paste markdown for `docs/log/*.md`
// and PR descriptions.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

type EvidenceTarget = 'r2' | 'github-release' | 'pr-guide';

interface UploadCliOptions {
  readonly files: readonly string[];
  readonly target: EvidenceTarget;
  readonly bucket?: string;
  readonly publicUrl?: string;
  readonly prefix?: string;
  readonly issue?: string;
  readonly release?: string;
  readonly repo: string;
  readonly alt?: string;
  readonly date: string;
  readonly dryRun: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

interface EvidenceCommand {
  readonly bin: string;
  readonly args: readonly string[];
}

interface EvidenceUploadPlan {
  readonly inputPath: string;
  readonly absPath: string;
  readonly fileName: string;
  readonly bytes: number;
  readonly sha256Prefix: string;
  readonly mimeType: string;
  readonly isImage: boolean;
  readonly altText: string;
  readonly target: EvidenceTarget;
  readonly objectKey?: string;
  readonly url: string;
  readonly urlNeedsPublicBase: boolean;
  readonly command?: EvidenceCommand;
  readonly guidance?: string;
}

interface EvidenceUploadResult {
  readonly plan: EvidenceUploadPlan;
  readonly uploaded: boolean;
  readonly dryRun: boolean;
  readonly markdown: string;
  readonly stdout?: string;
}

export type CommandRunner = (
  bin: string,
  args: readonly string[],
) => { readonly status: number | null; readonly stdout: string; readonly stderr: string };

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
};

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const DEFAULT_REPO = 'PaulKinlan/ring-world';
const DEFAULT_R2_BUCKET = 'arcward-evidence';
const DEFAULT_R2_PUBLIC_URL = 'https://pub-035e201dad5f449a9daf97ee66913182.r2.dev';
const SAFE_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SAFE_PREFIX_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const SAFE_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export const USAGE_TEXT = `Usage: node tools/check/src/upload-evidence-cli.ts <file...> [options]

Host review screenshots and videos outside git and emit markdown snippets for docs/log/*.md and PRs.

Options:
  --target <mode>      Upload target: r2 | github-release | pr-guide
                       (default: r2 if --bucket / ARCWARD_EVIDENCE_R2_BUCKET is set,
                        github-release if --release is set, else pr-guide)
  --bucket <name>      Cloudflare R2 bucket name (env: ARCWARD_EVIDENCE_R2_BUCKET; default with --target r2: ${DEFAULT_R2_BUCKET})
  --public-url <url>   Public HTTPS base URL for the R2 bucket (env: ARCWARD_EVIDENCE_PUBLIC_URL;
                       default for ${DEFAULT_R2_BUCKET}: ${DEFAULT_R2_PUBLIC_URL})
  --prefix <path>      Object key prefix for R2 uploads (default: evidence/<YYYY-MM-DD>[/issue-<n>])
  --issue <id>         Issue/PR number or task slug included in the R2 key prefix
  --release <tag>      GitHub Release tag for --target github-release
  --repo <owner/name>  GitHub repository for release URLs (default: ${DEFAULT_REPO})
  --alt <text>         Custom alt/label text for markdown snippet (single-file uploads)
  --date <YYYY-MM-DD>  Override UTC date folder in generated R2 keys
  --dry-run            Plan keys, commands, and markdown without executing uploads
  --json               Emit JSON output
  -h, --help           Show this help message

See docs/ops/evidence-hosting.md for setup and workflow details.`;

function assertSafeOption(name: string, value: string, re: RegExp): string {
  if (!value || value.startsWith('-') || value.includes('..') || !re.test(value)) {
    throw new Error(`Invalid ${name} value "${value}"`);
  }
  return value;
}

function assertSafeUrl(name: string, value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`Invalid ${name} URL "${value}"`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${name} must use https:// or http:// (got "${value}")`);
  }
  return value.replace(/\/+$/, '');
}

function sanitizeFileName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'evidence.bin';
  }
  return cleaned;
}

function humanizeFileName(rawName: string): string {
  const stem = rawName.slice(0, rawName.length - extname(rawName).length);
  return stem.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim() || rawName;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function defaultWranglerBin(repoRoot: string): { bin: string; prefixArgs: readonly string[] } {
  const localBin = join(
    repoRoot,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler',
  );
  if (existsSync(localBin)) {
    return { bin: localBin, prefixArgs: [] };
  }
  return { bin: 'npx', prefixArgs: ['wrangler'] };
}

function takeValue(argv: readonly string[], idx: number, flag: string): string {
  const val = argv[idx + 1];
  if (val === undefined || val.startsWith('-')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val;
}

/** Parses CLI flags and environment defaults for evidence uploads. */
export function parseUploadArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): UploadCliOptions {
  const files: string[] = [];
  let explicitTarget: EvidenceTarget | undefined;
  let bucket = env.ARCWARD_EVIDENCE_R2_BUCKET?.trim() || undefined;
  let publicUrl = env.ARCWARD_EVIDENCE_PUBLIC_URL?.trim() || undefined;
  let prefix: string | undefined;
  let issue: string | undefined;
  let release: string | undefined;
  let repo = env.ARCWARD_EVIDENCE_REPO?.trim() || DEFAULT_REPO;
  let alt: string | undefined;
  let date = new Date().toISOString().slice(0, 10);
  let dryRun = false;
  let json = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--target') {
      const val = takeValue(argv, i, arg);
      i++;
      if (val !== 'r2' && val !== 'github-release' && val !== 'pr-guide') {
        throw new Error(`Invalid --target "${val}" (expected r2, github-release, or pr-guide)`);
      }
      explicitTarget = val;
    } else if (arg === '--bucket') {
      bucket = takeValue(argv, i, arg);
      i++;
    } else if (arg === '--public-url') {
      publicUrl = takeValue(argv, i, arg);
      i++;
    } else if (arg === '--prefix') {
      prefix = takeValue(argv, i, arg);
      i++;
    } else if (arg === '--issue' || arg === '--task') {
      issue = takeValue(argv, i, arg);
      i++;
    } else if (arg === '--release') {
      release = takeValue(argv, i, arg);
      i++;
    } else if (arg === '--repo') {
      repo = takeValue(argv, i, arg);
      i++;
    } else if (arg === '--alt') {
      alt = takeValue(argv, i, arg);
      i++;
    } else if (arg === '--date') {
      date = takeValue(argv, i, arg);
      i++;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option "${arg}"`);
    } else {
      files.push(arg);
    }
  }

  if (help) {
    return {
      files,
      target: explicitTarget ?? 'pr-guide',
      repo,
      date,
      dryRun,
      json,
      help: true,
    };
  }

  if (files.length === 0) {
    throw new Error('Provide at least one local file path (run with --help for usage)');
  }

  const target: EvidenceTarget =
    explicitTarget ?? (bucket ? 'r2' : release ? 'github-release' : 'pr-guide');

  if (bucket !== undefined) {
    bucket = assertSafeOption('--bucket', bucket, SAFE_SEGMENT_RE);
  }
  if (publicUrl !== undefined) {
    publicUrl = assertSafeUrl('--public-url', publicUrl);
  }
  if (prefix !== undefined) {
    prefix = assertSafeOption('--prefix', prefix.replace(/^\/+|\/+$/g, ''), SAFE_PREFIX_RE);
  }
  if (issue !== undefined) {
    issue = assertSafeOption('--issue', issue.replace(/^#/, ''), SAFE_SEGMENT_RE);
  }
  if (release !== undefined) {
    release = assertSafeOption('--release', release, SAFE_SEGMENT_RE);
  }
  repo = assertSafeOption('--repo', repo, SAFE_REPO_RE);
  date = assertSafeOption('--date', date, /^\d{4}-\d{2}-\d{2}$/);

  if (target === 'r2' && !bucket) {
    bucket = DEFAULT_R2_BUCKET;
  }
  if (target === 'r2' && bucket === DEFAULT_R2_BUCKET && !publicUrl) {
    publicUrl = DEFAULT_R2_PUBLIC_URL;
  }
  if (target === 'github-release' && !release) {
    throw new Error(
      '--target github-release requires --release <tag> (see docs/ops/evidence-hosting.md)',
    );
  }

  return {
    files,
    target,
    bucket,
    publicUrl,
    prefix,
    issue,
    release,
    repo,
    alt,
    date,
    dryRun,
    json,
    help: false,
  };
}

/** Builds deterministic upload plans (content hash, MIME type, object key, command, URL). */
export function planEvidenceUploads(
  options: UploadCliOptions,
  repoRoot: string = resolve(import.meta.dirname, '../../..'),
): EvidenceUploadPlan[] {
  const plans: EvidenceUploadPlan[] = [];
  const wrangler = defaultWranglerBin(repoRoot);

  for (const inputPath of options.files) {
    const absPath = resolve(inputPath);
    if (!existsSync(absPath)) {
      throw new Error(`File not found: ${inputPath}`);
    }
    const st = lstatSync(absPath);
    if (!st.isFile()) {
      throw new Error(`Not a regular file: ${inputPath}`);
    }

    const rawBytes = readFileSync(absPath);
    const sha256Prefix = createHash('sha256').update(rawBytes).digest('hex').slice(0, 8);
    const rawBase = basename(absPath);
    const safeBase = sanitizeFileName(rawBase);
    const ext = extname(safeBase).toLowerCase();
    const mimeType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
    const isImage = IMAGE_EXTS.has(ext);
    const altText =
      options.alt && options.files.length === 1 ? options.alt : humanizeFileName(rawBase);

    if (options.target === 'r2') {
      const bucket = options.bucket as string;
      const scope = options.issue
        ? /^\d+$/.test(options.issue)
          ? `issue-${options.issue}`
          : options.issue
        : 'misc';
      const prefix = options.prefix ?? `evidence/${options.date}/${scope}`;
      const objectKey = `${prefix}/${sha256Prefix}-${safeBase}`;
      const url = options.publicUrl
        ? `${options.publicUrl}/${objectKey}`
        : `r2://${bucket}/${objectKey}`;
      plans.push({
        inputPath,
        absPath,
        fileName: safeBase,
        bytes: st.size,
        sha256Prefix,
        mimeType,
        isImage,
        altText,
        target: 'r2',
        objectKey,
        url,
        urlNeedsPublicBase: !options.publicUrl,
        command: {
          bin: wrangler.bin,
          args: [
            ...wrangler.prefixArgs,
            'r2',
            'object',
            'put',
            `${bucket}/${objectKey}`,
            '--file',
            absPath,
            '--content-type',
            mimeType,
            '--remote',
          ],
        },
      });
    } else if (options.target === 'github-release') {
      const release = options.release as string;
      const url = `https://github.com/${options.repo}/releases/download/${encodeURIComponent(release)}/${encodeURIComponent(rawBase)}`;
      plans.push({
        inputPath,
        absPath,
        fileName: rawBase,
        bytes: st.size,
        sha256Prefix,
        mimeType,
        isImage,
        altText,
        target: 'github-release',
        url,
        urlNeedsPublicBase: false,
        command: {
          bin: 'gh',
          args: ['release', 'upload', release, absPath, '--repo', options.repo, '--clobber'],
        },
      });
    } else {
      const placeholderUrl = `<paste-github-user-attachment-url-for-${safeBase}>`;
      plans.push({
        inputPath,
        absPath,
        fileName: safeBase,
        bytes: st.size,
        sha256Prefix,
        mimeType,
        isImage,
        altText,
        target: 'pr-guide',
        url: placeholderUrl,
        urlNeedsPublicBase: false,
        guidance: [
          `Drag and drop ${inputPath} (${formatSize(st.size)}, sha256:${sha256Prefix}) into your GitHub PR description or comment.`,
          'Copy the generated https://github.com/user-attachments/assets/... URL into the markdown snippet below.',
          'Or configure ARCWARD_EVIDENCE_R2_BUCKET + ARCWARD_EVIDENCE_PUBLIC_URL to upload directly with --target r2.',
        ].join(' '),
      });
    }
  }

  return plans;
}

function defaultRunner(bin: string, args: readonly string[]) {
  const res = spawnSync(bin, args, { encoding: 'utf8', shell: false });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

/** Builds a ready-to-paste markdown link/image snippet for a single evidence plan. */
export function buildSnippet(plan: EvidenceUploadPlan): string {
  const safeAlt = plan.altText.replace(/[[\]]/g, '');
  if (plan.isImage) {
    return `![${safeAlt}](${plan.url})`;
  }
  return `[${safeAlt} (${formatSize(plan.bytes)}, sha256:${plan.sha256Prefix})](${plan.url})`;
}

/** Executes (or dry-runs) a single upload plan. */
export function executeEvidenceUpload(
  plan: EvidenceUploadPlan,
  options: { readonly dryRun?: boolean; readonly runner?: CommandRunner } = {},
): EvidenceUploadResult {
  const dryRun = options.dryRun === true;
  const markdown = buildSnippet(plan);

  if (!plan.command || dryRun) {
    return {
      plan,
      uploaded: false,
      dryRun,
      markdown,
    };
  }

  const runner = options.runner ?? defaultRunner;
  const res = runner(plan.command.bin, plan.command.args);
  if (res.status !== 0) {
    throw new Error(
      `Upload command failed (exit ${res.status ?? 'null'}): ${plan.command.bin} ${plan.command.args.join(' ')}\n${res.stderr || res.stdout}`.trim(),
    );
  }

  return {
    plan,
    uploaded: true,
    dryRun: false,
    markdown,
    stdout: res.stdout.trim() || undefined,
  };
}

/** Formats human-readable CLI output including commands, guidance, and markdown snippets. */
export function formatEvidenceReport(
  results: readonly EvidenceUploadResult[],
  dryRun: boolean,
): string {
  const lines: string[] = [];
  for (const res of results) {
    const { plan } = res;
    const status = res.uploaded
      ? 'uploaded'
      : dryRun
        ? 'dry-run'
        : plan.target === 'pr-guide'
          ? 'pr-guide'
          : 'planned';
    lines.push(
      `[${status}] ${plan.inputPath} (${formatSize(plan.bytes)}, ${plan.mimeType}, sha256:${plan.sha256Prefix})`,
    );
    if (plan.objectKey) {
      lines.push(`  key: ${plan.objectKey}`);
    }
    if (plan.command) {
      lines.push(`  cmd: ${plan.command.bin} ${plan.command.args.join(' ')}`);
    }
    if (plan.guidance) {
      lines.push(`  next: ${plan.guidance}`);
    }
    if (plan.urlNeedsPublicBase) {
      lines.push(
        '  note: set --public-url or ARCWARD_EVIDENCE_PUBLIC_URL to emit a clickable HTTPS link.',
      );
    }
    lines.push(`  markdown: ${res.markdown}`);
  }
  return lines.join('\n');
}
