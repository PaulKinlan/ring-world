// Permanent static guard enforcing zero AI model identifiers in `docs/log/**` and commit
// messages (`origin/main..HEAD`). Contributors sign solely with tool and optional role
// (for example `[antigravity]`, `[antigravity light]`, `[claude planning]`, `[codex]`).
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { readSnapshotText } from './snapshot.ts';

function buildModelNameRegex(): RegExp {
  const tier = '(?:thinking|high|xhigh|medium|low)';
  const hyd = 'hydro' + 'gen';
  const gem = 'gem' + 'ini';
  const cla = 'cla' + 'ude';
  const op = 'op' + 'us';
  const son = 'son' + 'net';
  const hai = 'hai' + 'ku';
  const fab = 'fab' + 'le';
  const gp = 'g' + 'pt';
  const ne = 'ne' + 'on';
  const ast = 'as' + 'tra';
  const fl = 'fla' + 'sh';
  const fam = `(?:${op}|${son}|${hai}|${fab})`;
  const token = [
    `${hyd}-l-tf(?:-[a-z0-9]+)*`,
    `${hyd}\\s+l\\s+tf(?:\\s+[a-z]+)*`,
    `${gem}(?:[-_\\s]+(?:[34]\\.[0-9]+|[34](?!\\.[0-9]))(?!-${fl}-image-preview)(?:[-_\\s]+(?:${ne}|${hyd}|pro|${fl}|${tier}))*|[-_\\s]+(?:${fl}(?!-image-preview)|pro)(?:[-_\\s]+(?:next|worker|lite|${tier}))?)`,
    `(?:${cla}[-_\\s]+)?${fam}(?:[-_\\s]+[0-9]+(?:[._-][0-9]+)*)+(?:[-_\\s]+${tier})*`,
    `${gp}[-_\\s]*[456](?:\\.[0-9]+)?(?:[-_\\s]+(?:${ast}|codex|turbo|mini|nano|${tier}))*`,
  ].join('|');
  const bracket = `\\[\\s*(?:antigravity|${cla}|codex|fleet|pi)[^\\]]*?\\b(?:${hyd}|${ne}|${gem}|${fam}|${gp}|${ast})\\b[^\\]]*\\]`;
  const parens = [
    `\\(\\s*${cla}\\s*,\\s*${fam}(?:\\s+[0-9]+(?:\\.[0-9]+)*)?\\s*\\)`,
    `${cla}\\s*\\(\\s*${fam}\\s+[0-9.]+\\s*\\)`,
    `antigravity\\s*\\(\\s*${gem}(?:\\s+[^)]*)?\\)`,
  ].join('|');
  return new RegExp(`\\b(?:${token})\\b|${parens}|${bracket}`, 'gi');
}

const NO_MODEL_NAMES_RE = buildModelNameRegex();

function collectMarkdownFiles(dirAbs: string, out: string[]): void {
  if (!existsSync(dirAbs)) return;
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    const full = join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      collectMarkdownFiles(full, out);
    } else if (entry.name.endsWith('.md')) {
      out.push(full);
    }
  }
}

/** Returns distinct forbidden model-name matches found on a single text line or block. */
export function findModelNameViolations(text: string): string[] {
  const hits: string[] = [];
  const seen = new Set<string>();
  NO_MODEL_NAMES_RE.lastIndex = 0;
  for (let m = NO_MODEL_NAMES_RE.exec(text); m; m = NO_MODEL_NAMES_RE.exec(text)) {
    const token = m[0];
    if (!seen.has(token)) {
      seen.add(token);
      hits.push(token);
    }
  }
  return hits;
}

function checkCommitMessages(root: string): string[] {
  const hasOriginMain = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'origin/main'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (hasOriginMain.status !== 0) return [];

  const logRes = spawnSync('git', ['log', '--format=%H%x1f%B%x1e', 'origin/main..HEAD'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (logRes.status !== 0 || !logRes.stdout) return [];

  const errors: string[] = [];
  for (const record of logRes.stdout.split('\x1e')) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const sepIdx = trimmed.indexOf('\x1f');
    if (sepIdx < 0) continue;
    const sha = trimmed.slice(0, sepIdx).slice(0, 8);
    const body = trimmed.slice(sepIdx + 1);
    for (const hit of findModelNameViolations(body)) {
      errors.push(
        `no-model-names: commit ${sha} contains forbidden model identifier "${hit}" (sign only with tool/role, e.g. [antigravity])`,
      );
    }
  }
  return errors;
}

/**
 * Checks `docs/log/**` markdown files and `origin/main..HEAD` commit messages for forbidden model
 * identifiers. Gracefully skips the commit-range check when `origin/main` is absent (shallow/temp).
 */
export function checkNoModelNames(root: string): string[] {
  const errors: string[] = [];
  const logDir = join(root, 'docs/log');
  if (existsSync(logDir)) {
    const files: string[] = [];
    collectMarkdownFiles(logDir, files);
    files.sort();
    for (const full of files) {
      const rel = relative(root, full).replace(/\\/g, '/');
      const lines = readSnapshotText(full).split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? '';
        for (const hit of findModelNameViolations(line)) {
          errors.push(
            `no-model-names: ${rel}:${i + 1} contains forbidden model identifier "${hit}" (sign only with tool/role, e.g. [antigravity])`,
          );
        }
      }
    }
  }
  errors.push(...checkCommitMessages(root));
  return errors;
}
