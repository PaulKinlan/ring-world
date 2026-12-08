// Asks the configured npm registry for every package file in pnpm-lock.yaml and lists
// the ones it will not serve, with their publish dates. Use it when `pnpm install`
// fails on a missing file, to see every failure in one pass:
//
//   node tools/check/src/registry-probe.ts
//
// It needs no installed dependencies. It downloads each file with `npm pack`, so it
// uses the same registry and sign-in as an install would.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CONCURRENCY = 8;

interface Pkg {
  name: string;
  version: string;
}

function lockedPackages(lock: string): Pkg[] {
  const out: Pkg[] = [];
  let inPackages = false;
  for (const line of lock.split('\n')) {
    if (line.startsWith('packages:')) inPackages = true;
    else if (line.startsWith('snapshots:')) break;
    else if (inPackages) {
      const m = /^ {2}'?((?:@[^/@]+\/)?[^@']+)@([^:'(]+)'?:/.exec(line);
      if (m?.[1] && m[2]) out.push({ name: m[1], version: m[2] });
    }
  }
  return out;
}

function run(cmd: string, args: string[]): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { maxBuffer: 1 << 24, shell: process.platform === 'win32' },
      (e, out, err) => resolve({ ok: e === null, out, err }),
    );
  });
}

async function publishedAt(p: Pkg): Promise<string | null> {
  const r = await run('npm', ['view', `${p.name}@${p.version}`, 'time', '--json']);
  if (!r.ok) return null;
  try {
    const t = JSON.parse(r.out) as Record<string, string>;
    return t[p.version] ?? null;
  } catch {
    return null;
  }
}

const days = (iso: string | null): string =>
  iso === null
    ? 'age unknown'
    : `${((Date.now() - Date.parse(iso)) / 86_400_000).toFixed(1)} days old`;

const pkgs = lockedPackages(readFileSync('pnpm-lock.yaml', 'utf8'));
const registry = (await run('npm', ['config', 'get', 'registry'])).out.trim();
console.log(`Checking ${pkgs.length} package files against ${registry}`);

const dir = mkdtempSync(join(tmpdir(), 'arcward-probe-'));
const failed: { p: Pkg; why: string; at: string | null }[] = [];
const okAges: number[] = [];
let next = 0;
let done = 0;

async function worker(): Promise<void> {
  for (;;) {
    const p = pkgs[next++];
    if (!p) return;
    const r = await run('npm', [
      'pack',
      `${p.name}@${p.version}`,
      '--pack-destination',
      dir,
      '--silent',
    ]);
    const at = await publishedAt(p);
    if (r.ok) {
      if (at !== null) okAges.push((Date.now() - Date.parse(at)) / 86_400_000);
    } else {
      const why = /\b(E?\d{3}|E[A-Z]+)\b/.exec(r.err)?.[1] ?? 'failed';
      failed.push({ p, why, at });
    }
    if (++done % 25 === 0) console.log(`  ${done} of ${pkgs.length}`);
  }
}

await Promise.all(Array.from({ length: CONCURRENCY }, worker));
rmSync(dir, { recursive: true, force: true });

failed.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
console.log(`\n${pkgs.length - failed.length} served, ${failed.length} refused.`);
for (const f of failed) {
  console.log(`  REFUSED ${f.p.name}@${f.p.version}  ${f.why}  ${days(f.at)}`);
}
if (okAges.length > 0) {
  console.log(
    `\nYoungest file the registry did serve: ${Math.min(...okAges).toFixed(1)} days old.`,
  );
}
if (failed.length > 0) {
  console.log('Paste this output into the project chat. If every refused file is younger than');
  console.log('every served one, the registry has an age rule and the list shows how long it is.');
  process.exitCode = 1;
}
