// Lints docs/tasks/*.md front matter (format in docs/tasks/README.md) and builds the board.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter } from './yaml-lite.ts';

export interface Task {
  id: string;
  title: string;
  milestone: string;
  wave: number;
  package: string;
  owns: string[];
  depends_on: string[];
  critical_path: boolean;
  size: 'S' | 'M' | 'L';
  design: string[];
}

const REQUIRED_SECTIONS = ['## Goal'];

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export function readTasks(root: string): { tasks: Task[]; errors: string[] } {
  const dir = join(root, 'docs', 'tasks');
  const errors: string[] = [];
  const tasks: Task[] = [];
  if (!existsSync(dir)) return { tasks, errors };
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.md') || file === 'README.md') continue;
    const where = `docs/tasks/${file}`;
    const raw = readFileSync(join(dir, file), 'utf8');
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(raw);
    if (!m) {
      errors.push(`${where}: missing front matter between --- lines`);
      continue;
    }
    let fm: Record<string, unknown>;
    try {
      fm = parseFrontmatter(m[1] ?? '') as Record<string, unknown>;
    } catch (e) {
      errors.push(
        `${where}: front matter is not valid YAML: ${(e as Error).message.split('\n')[0]}`,
      );
      continue;
    }
    if (typeof fm !== 'object' || fm === null || Array.isArray(fm)) {
      errors.push(`${where}: front matter must be a list of key: value fields`);
      continue;
    }
    const id = file.slice(0, -3);
    const rawId = ownField(fm, 'id');
    const rawTitle = ownField(fm, 'title');
    const rawMilestone = ownField(fm, 'milestone');
    const rawWave = ownField(fm, 'wave');
    const rawPkg = ownField(fm, 'package');
    const rawOwns = ownField(fm, 'owns');
    const rawDeps = ownField(fm, 'depends_on');
    const rawCritical = ownField(fm, 'critical_path');
    const rawSize = ownField(fm, 'size');
    const rawDesign = ownField(fm, 'design');

    if (rawId !== id)
      errors.push(`${where}: id '${String(rawId)}' must match the file name '${id}'`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) errors.push(`${where}: id must be kebab-case`);
    if (typeof rawTitle !== 'string' || !rawTitle.trim())
      errors.push(`${where}: title is required`);
    if (typeof rawMilestone !== 'string' || !rawMilestone.trim())
      errors.push(`${where}: milestone is required`);
    if (typeof rawWave !== 'number' || !Number.isInteger(rawWave) || rawWave < 0)
      errors.push(`${where}: wave must be a whole number`);
    if (typeof rawPkg !== 'string' || !rawPkg.trim()) errors.push(`${where}: package is required`);
    const validOwns =
      Array.isArray(rawOwns) &&
      rawOwns.length > 0 &&
      rawOwns.every((o): o is string => typeof o === 'string' && o.trim().length > 0);
    if (!validOwns) errors.push(`${where}: owns must list files or folders`);
    let dependsOn: string[] = [];
    if (!Array.isArray(rawDeps) || rawDeps.some((d) => typeof d !== 'string')) {
      errors.push(`${where}: depends_on must be a list of task ids (may be empty)`);
    } else {
      dependsOn = rawDeps as string[];
    }
    if (typeof rawCritical !== 'boolean')
      errors.push(`${where}: critical_path must be true or false`);
    if (rawSize !== 'S' && rawSize !== 'M' && rawSize !== 'L')
      errors.push(`${where}: size must be S, M or L`);
    if (Object.hasOwn(fm, 'status'))
      errors.push(`${where}: no status field; status lives on the issue and the PR`);
    for (const s of REQUIRED_SECTIONS) {
      if (!(m[2] ?? '').includes(s)) errors.push(`${where}: missing section '${s}'`);
    }
    tasks.push({
      id: typeof rawId === 'string' ? rawId : id,
      title: typeof rawTitle === 'string' ? rawTitle : '',
      milestone: typeof rawMilestone === 'string' ? rawMilestone : '',
      wave: typeof rawWave === 'number' && Number.isInteger(rawWave) ? rawWave : 0,
      package: typeof rawPkg === 'string' ? rawPkg : '',
      owns: validOwns ? (rawOwns as string[]) : [],
      depends_on: dependsOn,
      critical_path: rawCritical === true,
      size: rawSize === 'S' || rawSize === 'M' || rawSize === 'L' ? rawSize : 'M',
      design: Array.isArray(rawDesign)
        ? rawDesign.filter((d): d is string => typeof d === 'string')
        : [],
    });
  }
  const ids = new Set(tasks.map((t) => t.id));
  for (const t of tasks) {
    for (const d of t.depends_on ?? []) {
      if (!ids.has(d)) errors.push(`docs/tasks/${t.id}.md: depends on unknown task '${d}'`);
    }
  }
  errors.push(...findCycles(tasks));
  return { tasks, errors };
}

function findCycles(tasks: Task[]): string[] {
  const deps = new Map(tasks.map((t) => [t.id, t.depends_on ?? []]));
  const state = new Map<string, 'visiting' | 'done'>();
  const errors: string[] = [];
  const visit = (id: string, path: string[]): void => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') {
      errors.push(
        `docs/tasks: dependency cycle ${[...path.slice(path.indexOf(id)), id].join(' -> ')}`,
      );
      return;
    }
    state.set(id, 'visiting');
    for (const d of deps.get(id) ?? []) if (deps.has(d)) visit(d, [...path, id]);
    state.set(id, 'done');
  };
  for (const t of tasks) visit(t.id, []);
  return errors;
}

/** The board: tasks by wave, with what each waits on. Nothing is written to disk. */
export function formatBoard(tasks: Task[], done: ReadonlySet<string> = new Set()): string {
  const waves = [...new Set(tasks.map((t) => t.wave))].sort((a, b) => a - b);
  const lines: string[] = [];
  for (const w of waves) {
    lines.push(`wave ${w}`);
    for (const t of tasks.filter((x) => x.wave === w).sort((a, b) => a.id.localeCompare(b.id))) {
      const waiting = t.depends_on.filter((d) => !done.has(d));
      const mark = done.has(t.id) ? 'done ' : waiting.length === 0 ? 'ready' : 'wait ';
      const cp = t.critical_path ? ' *' : '';
      const after = waiting.length && !done.has(t.id) ? `  (after ${waiting.join(', ')})` : '';
      lines.push(`  ${mark} ${t.id} [${t.size}]${cp}${after}`);
    }
  }
  lines.push(
    '',
    '* = on the critical path. done = listed in --done; status lives on GitHub issues.',
  );
  return lines.join('\n');
}
