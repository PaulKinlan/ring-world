import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BenchScene, GpuCheckSpec } from './types.ts';

export const BENCH_ROOT = resolve(import.meta.dirname, '..');
export const REPO_ROOT = resolve(BENCH_ROOT, '../..');
export const SCENES_DIR = join(BENCH_ROOT, 'scenes');
export const GPU_CHECKS_DIR = join(BENCH_ROOT, 'gpu-checks');

function listTsFiles(dir: string): string[] {
  if (typeof dir !== 'string' || !dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'))
    .sort()
    .map((f) => join(dir, f));
}

/** Discovers all benchmark scenes in `tools/bench/scenes/*.ts` by folder scan. */
export async function discoverScenes(scenesDir = SCENES_DIR): Promise<BenchScene[]> {
  const files = listTsFiles(scenesDir);
  const scenes: BenchScene[] = [];
  for (const file of files) {
    const mod = (await import(pathToFileURL(file).href)) as {
      default?: BenchScene;
      scene?: BenchScene;
    };
    const s = mod.default ?? mod.scene;
    if (!s || typeof s.id !== 'string' || !Array.isArray(s.keyframes)) {
      throw new Error(`scene file ${file} must default-export a BenchScene`);
    }
    const expectedId = basename(file, '.ts');
    if (s.id !== expectedId) {
      throw new Error(`scene id "${s.id}" in ${file} must match filename "${expectedId}"`);
    }
    scenes.push(s);
  }
  return scenes;
}

/** Discovers all real-GPU check specs in `tools/bench/gpu-checks/*.ts` by folder scan. */
export function discoverGpuCheckFiles(checksDir = GPU_CHECKS_DIR): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of listTsFiles(checksDir)) {
    out.set(basename(file, '.ts'), file);
  }
  return out;
}

export type LoadedGpuCheck =
  | { kind: 'spec'; file: string; spec: GpuCheckSpec }
  | { kind: 'script'; file: string };

/**
 * Loads `tools/bench/gpu-checks/<task-id>.ts`.
 * Supports both declarative `export default GpuCheckSpec` modules and standalone
 * executable scripts (such as `render-core.ts`) without executing scripts on inspect.
 */
export async function loadGpuCheckSpec(
  taskId: string,
  checksDir = GPU_CHECKS_DIR,
): Promise<LoadedGpuCheck> {
  if (typeof taskId !== 'string' || !taskId) {
    throw new Error(`invalid task id: "${String(taskId)}"`);
  }
  const map = discoverGpuCheckFiles(checksDir);
  const file = map.get(taskId);
  if (!file) {
    const available = [...map.keys()];
    const hint = available.length > 0 ? ` Available: ${available.join(', ')}.` : '';
    throw new Error(`no GPU check spec found at tools/bench/gpu-checks/${taskId}.ts.${hint}`);
  }
  const src = readFileSync(file, 'utf8');
  const hasExport = /^\s*export\s+(?:default\b|const\s+gpuCheck\b)/m.test(src);
  if (!hasExport) {
    return { kind: 'script', file };
  }
  const mod = (await import(pathToFileURL(file).href)) as {
    default?: GpuCheckSpec;
    gpuCheck?: GpuCheckSpec;
  };
  const spec = mod.default ?? mod.gpuCheck;
  if (!spec || typeof spec.taskId !== 'string') {
    throw new Error(`GPU check file ${file} must default-export a GpuCheckSpec`);
  }
  return { kind: 'spec', file, spec };
}

/**
 * Reads the `## Needs a real GPU` section of `docs/tasks/<task-id>.md`.
 * Throws if the task file or section does not exist.
 */
export function readNeedsRealGpuSection(taskId: string, repoRoot = REPO_ROOT): string {
  if (typeof taskId !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(taskId)) {
    throw new Error(`invalid task id: "${String(taskId)}"`);
  }
  if (typeof repoRoot !== 'string' || !repoRoot) {
    throw new Error(`invalid repo root: "${String(repoRoot)}"`);
  }
  const taskFile = join(repoRoot, 'docs', 'tasks', `${taskId}.md`);
  if (!existsSync(taskFile)) {
    throw new Error(`task file not found: docs/tasks/${taskId}.md`);
  }
  const md = readFileSync(taskFile, 'utf8');
  const heading = /^##\s+Needs a real GPU\s*$/im.exec(md);
  if (!heading || heading.index === undefined) {
    throw new Error(`docs/tasks/${taskId}.md has no "## Needs a real GPU" section`);
  }
  const after = md.slice(heading.index + heading[0].length);
  const nextHeading = /^##\s+/m.exec(after);
  const body = (nextHeading ? after.slice(0, nextHeading.index) : after).trim();
  if (!body) {
    throw new Error(`docs/tasks/${taskId}.md has an empty "## Needs a real GPU" section`);
  }
  return body;
}
