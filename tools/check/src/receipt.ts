// SHA-bound local verification receipt (`.git/arcward-check-receipt.json`) written by
// `pnpm check` and verified by `.githooks/pre-push` and `pnpm pr:merge`.
// Works identically in standard clones and git worktrees by resolving `git rev-parse --git-dir`.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const RECEIPT_FILENAME = 'arcward-check-receipt.json';
export const RECEIPT_VERSION = 1;

export interface CheckReceipt {
  readonly version: number;
  readonly headSha: string;
  readonly shortSha: string;
  readonly treeHash: string;
  readonly originMainSha: string | null;
  readonly originMainMerged: boolean;
  readonly dirty: boolean;
  readonly mode: 'affected' | 'all';
  readonly browser: 'changed' | 'all' | 'none';
  readonly tasks: readonly string[];
  readonly durationSec: number;
  readonly timestamp: string;
}

export interface GitRepoState {
  readonly gitDir: string | null;
  readonly headSha: string | null;
  readonly shortSha: string | null;
  readonly treeHash: string | null;
  readonly originMainSha: string | null;
  readonly originMainMerged: boolean;
  readonly dirty: boolean;
  readonly branch: string | null;
}

export interface VerifyReceiptOptions {
  readonly requireClean?: boolean;
  readonly requireOriginMainMerged?: boolean;
  readonly maxAgeMs?: number;
}

export interface VerifyReceiptResult {
  readonly ok: boolean;
  readonly reasons: string[];
  readonly receipt: CheckReceipt | null;
  readonly state: GitRepoState;
}

function runGit(root: string, args: readonly string[]): { ok: boolean; stdout: string } {
  const res = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return { ok: res.status === 0, stdout: (res.stdout ?? '').trim() };
}

/** Resolves the active git directory (works in both normal repos and linked worktrees). */
export function resolveGitDir(root: string): string | null {
  const r = runGit(root, ['rev-parse', '--git-dir']);
  if (!r.ok || !r.stdout) return null;
  return resolve(root, r.stdout);
}

/** Captures current HEAD, tree hash, origin/main ancestry, and dirty status. */
export function readGitState(root: string): GitRepoState {
  const gitDir = resolveGitDir(root);
  const head = runGit(root, ['rev-parse', 'HEAD']);
  const headSha = head.ok && head.stdout ? head.stdout : null;
  const shortRes = runGit(root, ['rev-parse', '--short', 'HEAD']);
  const shortSha =
    shortRes.ok && shortRes.stdout ? shortRes.stdout : (headSha?.slice(0, 8) ?? null);
  const treeRes = runGit(root, ['rev-parse', 'HEAD^{tree}']);
  const treeHash = treeRes.ok && treeRes.stdout ? treeRes.stdout : null;
  const originMain = runGit(root, ['rev-parse', 'origin/main']);
  const originMainSha = originMain.ok && originMain.stdout ? originMain.stdout : null;
  const originMainMerged = originMainSha
    ? runGit(root, ['merge-base', '--is-ancestor', originMainSha, 'HEAD']).ok
    : true;
  const status = runGit(root, ['status', '--porcelain']);
  const dirty = status.ok ? status.stdout.length > 0 : false;
  const branchRes = runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = branchRes.ok && branchRes.stdout ? branchRes.stdout : null;
  return {
    gitDir,
    headSha,
    shortSha,
    treeHash,
    originMainSha,
    originMainMerged,
    dirty,
    branch,
  };
}

export function receiptPathForRoot(root: string): string | null {
  const gitDir = resolveGitDir(root);
  return gitDir ? join(gitDir, RECEIPT_FILENAME) : null;
}

export function writeCheckReceipt(root: string, receipt: CheckReceipt): string | null {
  const filePath = receiptPathForRoot(root);
  if (!filePath) return null;
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  return filePath;
}

export function readCheckReceipt(root: string): CheckReceipt | null {
  const filePath = receiptPathForRoot(root);
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (
      obj.version !== RECEIPT_VERSION ||
      typeof obj.headSha !== 'string' ||
      typeof obj.shortSha !== 'string' ||
      typeof obj.treeHash !== 'string' ||
      typeof obj.originMainMerged !== 'boolean' ||
      typeof obj.dirty !== 'boolean' ||
      (obj.mode !== 'affected' && obj.mode !== 'all') ||
      (obj.browser !== 'changed' && obj.browser !== 'all' && obj.browser !== 'none') ||
      !Array.isArray(obj.tasks) ||
      typeof obj.durationSec !== 'number' ||
      !Number.isFinite(obj.durationSec) ||
      typeof obj.timestamp !== 'string'
    ) {
      return null;
    }
    return {
      version: obj.version,
      headSha: obj.headSha,
      shortSha: obj.shortSha,
      treeHash: obj.treeHash,
      originMainSha: typeof obj.originMainSha === 'string' ? obj.originMainSha : null,
      originMainMerged: obj.originMainMerged,
      dirty: obj.dirty,
      mode: obj.mode,
      browser: obj.browser,
      tasks: obj.tasks.filter((t): t is string => typeof t === 'string'),
      durationSec: obj.durationSec,
      timestamp: obj.timestamp,
    };
  } catch {
    return null;
  }
}

/**
 * Verifies that a valid, fresh `pnpm check` receipt exists for the exact current `HEAD`
 * commit and tree hash.
 */
export function verifyCheckReceipt(
  root: string,
  options: VerifyReceiptOptions = {},
): VerifyReceiptResult {
  const requireClean = options.requireClean ?? true;
  const requireOriginMainMerged = options.requireOriginMainMerged ?? true;
  const state = readGitState(root);
  const receipt = readCheckReceipt(root);
  const reasons: string[] = [];

  if (!state.headSha || !state.treeHash) {
    reasons.push('unable to determine current git HEAD');
  }
  if (requireClean && state.dirty) {
    reasons.push('working tree has uncommitted changes');
  }
  if (requireOriginMainMerged && state.originMainSha && !state.originMainMerged) {
    reasons.push(
      `HEAD is behind origin/main (${state.originMainSha.slice(0, 8)}); merge origin/main first`,
    );
  }
  if (!receipt) {
    reasons.push(`no passing check receipt found (${RECEIPT_FILENAME})`);
  } else {
    if (state.headSha && receipt.headSha !== state.headSha) {
      reasons.push(
        `receipt is for commit ${receipt.shortSha}, but HEAD is ${state.shortSha ?? state.headSha.slice(0, 8)}`,
      );
    }
    if (state.treeHash && receipt.treeHash !== state.treeHash) {
      reasons.push('receipt tree hash does not match HEAD^{tree}');
    }
    if (requireClean && receipt.dirty) {
      reasons.push(
        'receipt was recorded on a dirty working tree; re-run pnpm check after committing',
      );
    }
    if (requireOriginMainMerged && state.originMainSha && !receipt.originMainMerged) {
      reasons.push('receipt was recorded before origin/main was merged');
    }
    if (
      typeof options.maxAgeMs === 'number' &&
      Number.isFinite(options.maxAgeMs) &&
      options.maxAgeMs > 0
    ) {
      const recordedMs = Date.parse(receipt.timestamp);
      if (!Number.isFinite(recordedMs) || Date.now() - recordedMs > options.maxAgeMs) {
        reasons.push('receipt has expired');
      }
    }
  }

  return { ok: reasons.length === 0, reasons, receipt, state };
}
