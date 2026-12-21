// `pnpm pr:merge <pr>`: safe local pre-merge gate for humans and agents (zero GitHub Actions).
//
// 1. Fetches `origin/main` (unless `--skip-fetch`) and verifies clean tree + `origin/main` merged.
// 2. Verifies a fresh SHA-bound `.git/arcward-check-receipt.json` for exact `HEAD` (running
//    `pnpm check --strict` automatically if missing or stale, unless `--no-run-check`).
// 3. Verifies zero open `main-red` issues (unless `--allow-main-red`).
// 4. Verifies PR `<pr>` is open, not draft, and its head SHA matches local `HEAD`.
// 5. Requires existing ready, check and review evidence; pins the squash to that exact SHA.
// The dedicated merger must still check threads, reviewer independence and GPU evidence.
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type CheckReceipt, verifyCheckReceipt } from './receipt.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export interface MergePrArgs {
  readonly prNumber: number;
  readonly dryRun: boolean;
  readonly skipFetch: boolean;
  readonly noRunCheck: boolean;
  readonly allowMainRed: boolean;
  readonly agentPrefix: string;
}

export function parseMergePrArgs(argv: readonly string[]): MergePrArgs | { error: string } {
  let prNumber: number | null = null;
  let dryRun = false;
  let skipFetch = false;
  let noRunCheck = false;
  let allowMainRed = false;
  let agentPrefix = '';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--skip-fetch') skipFetch = true;
    else if (arg === '--no-run-check') noRunCheck = true;
    else if (arg === '--allow-main-red') allowMainRed = true;
    else if (arg.startsWith('--agent=')) agentPrefix = arg.slice('--agent='.length).trim();
    else if (/^\d+$/.test(arg) && prNumber === null) {
      const parsed = Number.parseInt(arg, 10);
      if (parsed > 0) prNumber = parsed;
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }

  if (prNumber === null) {
    return {
      error:
        'usage: pnpm pr:merge <pr-number> [--dry-run] [--skip-fetch] [--no-run-check] [--allow-main-red] [--agent="[tool model]"]',
    };
  }
  return { prNumber, dryRun, skipFetch, noRunCheck, allowMainRed, agentPrefix };
}

export function formatCheckPassedComment(receipt: CheckReceipt, agentPrefix = ''): string {
  const prefix = agentPrefix ? `${agentPrefix} ` : '';
  return `${prefix}pnpm check passed on ${receipt.shortSha} (${receipt.durationSec.toFixed(0)} s, mode=${receipt.mode}, browser=${receipt.browser}, tasks=${receipt.tasks.join(',')})`;
}

interface Evidence {
  authorAssociation: string;
  body: string;
}

interface Review extends Evidence {
  state: string;
  commit: { oid: string } | null;
}

function trusted(entry: Evidence): boolean {
  return ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(entry.authorAssociation);
}

// Agents share a GitHub login. Accept only signed, explicit attestations, not
// mentions in prose. Nonstandard reviews and render exceptions need manual review.
const checkLine = /^\[([^\]\r\n]+)\]\s+pnpm check (passed|failed) on `?([a-f0-9]{7,40})\b/i;
const verdictLine =
  /^\[([^\]\r\n]+)\]\s+VERDICT: PASS on head `?([a-f0-9]{7,40})`?\s+—\s+correctness: PASS; performance: PASS; security: PASS\s*$/i;

export function evidenceBlocker(
  head: string,
  comments: Evidence[],
  reviews: Review[],
): string | null {
  const check = comments
    .filter(trusted)
    .map((c) => checkLine.exec(c.body))
    .findLast((match) => match?.[3] && head.startsWith(match[3].toLowerCase()));
  if (check?.[2]?.toLowerCase() !== 'passed')
    return 'Missing passing pnpm check comment on this head.';

  // GitHub can attach a review to a newer commit than the one read by the reviewer.
  const review = reviews.at(-1);
  const verdict = verdictLine.exec(review?.body.split('\n', 1)[0] ?? '');
  if (
    !review ||
    !trusted(review) ||
    !['COMMENTED', 'APPROVED'].includes(review.state) ||
    review.commit?.oid !== head ||
    !verdict?.[2] ||
    !head.startsWith(verdict[2].toLowerCase()) ||
    verdict[1]?.trim().toLowerCase() === check[1]?.trim().toLowerCase()
  ) {
    return 'Need an independent PASS review attached to and explicitly verdicting this head.';
  }
  return null;
}

function execCmd(
  cmd: string,
  args: readonly string[],
  capture = true,
): { ok: boolean; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  return {
    ok: r.status === 0,
    stdout: typeof r.stdout === 'string' ? r.stdout.trim() : '',
    stderr: typeof r.stderr === 'string' ? r.stderr.trim() : '',
  };
}

function detectRepoSlug(): string | null {
  const r = execCmd('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
  return r.ok && r.stdout ? r.stdout : null;
}

interface MergePr {
  state: string;
  isDraft: boolean;
  headRefOid: string;
  url: string;
  baseRefName: string;
  baseRefOid: string;
  labels: { nodes: { name: string }[] };
  comments: { nodes: Evidence[] };
  reviews: { nodes: Review[] };
}

// gh 2.46's `pr view --json` lacks baseRefOid and review authorAssociation.
// Ask GitHub directly for a single snapshot. Missing evidence outside the last
// page of comments blocks the merge rather than accepting an older page.
export function fetchMergePr(repoSlug: string, number: number, run = execCmd): MergePr {
  const [owner, name] = repoSlug.split('/');
  const result = run('gh', [
    'api',
    'graphql',
    '-f',
    `owner=${owner}`,
    '-f',
    `name=${name}`,
    '-F',
    `number=${number}`,
    '-f',
    `query=query($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) {
          state isDraft headRefOid url baseRefName baseRefOid
          labels(first: 100) { nodes { name } }
          comments(last: 100) { nodes { authorAssociation body } }
          reviews(last: 1) { nodes { authorAssociation body state commit { oid } } }
        }
      }
    }`,
  ]);
  if (!result.ok) throw new Error(`Failed to inspect PR #${number}: ${result.stderr}`);
  const response = JSON.parse(result.stdout) as {
    errors?: unknown[];
    data?: { repository?: { pullRequest?: MergePr } };
  };
  const pr = response.data?.repository?.pullRequest;
  if (
    response.errors?.length ||
    !pr?.baseRefOid ||
    !pr.headRefOid ||
    typeof pr.isDraft !== 'boolean' ||
    !Array.isArray(pr.labels?.nodes) ||
    !Array.isArray(pr.comments?.nodes) ||
    !Array.isArray(pr.reviews?.nodes)
  ) {
    throw new Error(`Incomplete GitHub response for PR #${number}.`);
  }
  return pr;
}

function main() {
  const parsed = parseMergePrArgs(process.argv.slice(2));
  if ('error' in parsed) {
    console.error(parsed.error);
    process.exit(2);
  }

  if (!parsed.skipFetch) {
    console.log('▶ Fetching origin/main...');
    const fetchRes = execCmd('git', ['fetch', 'origin', 'main'], false);
    if (!fetchRes.ok) {
      console.error('Failed to fetch origin/main.');
      process.exit(1);
    }
  }

  let verified = verifyCheckReceipt(ROOT, {
    requireClean: true,
    requireOriginMainMerged: true,
  });

  if (!verified.ok) {
    if (verified.state.dirty) {
      console.error('Cannot merge: working tree has uncommitted changes.');
      process.exit(1);
    }
    if (verified.state.originMainSha && !verified.state.originMainMerged) {
      console.error(
        `Cannot merge: origin/main (${verified.state.originMainSha.slice(0, 8)}) is not merged into HEAD. Run \`git merge origin/main\` first.`,
      );
      process.exit(1);
    }
    if (parsed.noRunCheck) {
      console.error('Cannot merge: missing or stale check receipt:');
      for (const reason of verified.reasons) console.error(`  - ${reason}`);
      process.exit(1);
    }
    console.log('▶ Running `pnpm check --strict` for current HEAD...');
    const checkRes = execCmd(
      'node',
      [join(ROOT, 'tools/check/src/run-check.ts'), '--strict'],
      false,
    );
    if (!checkRes.ok) {
      console.error('`pnpm check --strict` failed; aborting merge.');
      process.exit(1);
    }
    verified = verifyCheckReceipt(ROOT, {
      requireClean: true,
      requireOriginMainMerged: true,
    });
    if (!verified.ok || !verified.receipt) {
      console.error('Receipt verification still failed after running pnpm check:');
      for (const reason of verified.reasons) console.error(`  - ${reason}`);
      process.exit(1);
    }
  }

  const receipt = verified.receipt as CheckReceipt;
  const repoSlug = detectRepoSlug();
  if (!repoSlug) {
    console.error('Unable to determine GitHub repository via `gh repo view`.');
    process.exit(1);
  }

  if (!parsed.allowMainRed) {
    const redRes = execCmd('gh', [
      'api',
      `repos/${repoSlug}/issues?state=open&labels=main-red`,
      '--jq',
      'length',
    ]);
    if (!redRes.ok) {
      console.error(`Failed to check main-red issues: ${redRes.stderr}`);
      process.exit(1);
    }
    const openMainRed = Number.parseInt(redRes.stdout, 10);
    if (openMainRed > 0) {
      console.error(
        `Blocked: ${openMainRed} open main-red issue(s) exist. Only the fix may merge (use --allow-main-red if this PR fixes it).`,
      );
      process.exit(1);
    }
  }

  const pr = fetchMergePr(repoSlug, parsed.prNumber);
  if (pr.state !== 'OPEN') {
    console.error(`PR #${parsed.prNumber} is ${pr.state}, not OPEN.`);
    process.exit(1);
  }
  if (pr.isDraft) {
    console.error(`PR #${parsed.prNumber} is still a draft. Mark it ready first.`);
    process.exit(1);
  }
  if (pr.headRefOid !== receipt.headSha) {
    console.error(
      `PR #${parsed.prNumber} head (${pr.headRefOid.slice(0, 8)}) does not match checked local HEAD (${receipt.shortSha}). Push your latest commit first.`,
    );
    process.exit(1);
  }

  if (pr.baseRefName !== 'main' || pr.baseRefOid !== verified.state.originMainSha) {
    console.error('PR base is not the checked origin/main. Fetch and verify again.');
    process.exit(1);
  }
  if (!pr.labels.nodes.some((label) => label.name === 'ready')) {
    console.error('Missing ready label. Wait for the author.');
    process.exit(1);
  }
  const blocker = evidenceBlocker(receipt.headSha, pr.comments.nodes, pr.reviews.nodes);
  if (blocker) {
    console.error(blocker);
    process.exit(1);
  }
  if (parsed.dryRun) {
    console.log(
      `[dry-run] Would squash-merge PR #${parsed.prNumber} (${pr.url}) at ${receipt.headSha}`,
    );
    process.exit(0);
  }

  const mergeRes = execCmd(
    'gh',
    ['pr', 'merge', String(parsed.prNumber), '--squash', '--match-head-commit', receipt.headSha],
    false,
  );
  if (!mergeRes.ok) {
    console.error(`gh pr merge --squash failed for PR #${parsed.prNumber}.`);
    process.exit(1);
  }
  console.log(`Merged PR #${parsed.prNumber} after verified pnpm check on ${receipt.shortSha}.`);
}

if (import.meta.main) main();
