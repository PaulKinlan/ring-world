// Zero-dependency deterministic static site builder for Arcward GitHub Pages (`main:/docs`).
// Usage:
//   node tools/site/build.ts          (writes generated HTML/CSS/.nojekyll into docs/)
//   node tools/site/build.ts --check  (verifies docs/ matches fresh deterministic output)
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderChangelogPage } from './pages-archive.ts';
import { renderArchitecturePage, renderHomePage } from './pages-home.ts';
import { renderResearchPage } from './pages-research.ts';
import { parseChangelogEntries, parseDesignIndex } from './parse-docs.ts';

const SITE_TOOL_DIR = dirname(fileURLToPath(import.meta.url));
const REMOVED_SITE_FILES = ['docs/decisions/index.html'] as const;

interface SiteBuildResult {
  readonly files: ReadonlyMap<string, string>;
  readonly designDocCount: number;
  readonly changelogCount: number;
}

/** Compiles all GitHub Pages static outputs purely in memory from canonical repo docs/. */
export function buildSiteFiles(repoRoot: string): SiteBuildResult {
  const designDocs = parseDesignIndex(repoRoot);
  const changelog = parseChangelogEntries(repoRoot);
  const siteCss = readFileSync(join(SITE_TOOL_DIR, 'site.css'), 'utf8');

  const files = new Map<string, string>([
    ['docs/.nojekyll', ''],
    ['docs/site.css', siteCss],
    [
      'docs/index.html',
      renderHomePage({
        designDocs,
        changelog: changelog.entries,
      }),
    ],
    ['docs/architecture/index.html', renderArchitecturePage(designDocs)],
    ['docs/research/index.html', renderResearchPage()],
    ['docs/changelog/index.html', renderChangelogPage(changelog.entries, changelog.source)],
  ]);

  return {
    files,
    designDocCount: designDocs.length,
    changelogCount: changelog.entries.length,
  };
}

/** Writes all generated files deterministically into `repoRoot`. */
function writeSiteFiles(repoRoot: string): SiteBuildResult {
  const result = buildSiteFiles(repoRoot);
  for (const [relPath, content] of result.files) {
    const absPath = join(repoRoot, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, 'utf8');
  }
  for (const relPath of REMOVED_SITE_FILES) {
    rmSync(join(repoRoot, relPath), { force: true });
  }
  return result;
}

/** Checks that every generated file on disk matches fresh output byte-for-byte. */
export function verifyCommittedSite(repoRoot: string): string[] {
  const result = buildSiteFiles(repoRoot);
  const diffs: string[] = [];
  for (const [relPath, expected] of result.files) {
    const absPath = join(repoRoot, relPath);
    if (!existsSync(absPath)) {
      diffs.push(`${relPath}: missing`);
      continue;
    }
    const actual = readFileSync(absPath, 'utf8');
    if (actual !== expected) {
      diffs.push(`${relPath}: out of date (run 'node tools/site/build.ts')`);
    }
  }
  for (const relPath of REMOVED_SITE_FILES) {
    if (existsSync(join(repoRoot, relPath))) {
      diffs.push(`${relPath}: stale retired page still present (run 'node tools/site/build.ts')`);
    }
  }
  return diffs;
}

const THIS_FILE = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === resolve(THIS_FILE)) {
  const repoRoot = resolve(SITE_TOOL_DIR, '../..');
  const checkOnly = process.argv.includes('--check');
  if (checkOnly) {
    const diffs = verifyCommittedSite(repoRoot);
    if (diffs.length > 0) {
      for (const msg of diffs) console.error(msg);
      process.exit(1);
    }
    console.log('Static GitHub Pages output in docs/ is up to date.');
  } else {
    const res = writeSiteFiles(repoRoot);
    console.log(
      `Built ${res.files.size} static files into docs/ (${res.designDocCount} design docs, ${res.changelogCount} changelog entries).`,
    );
  }
}
