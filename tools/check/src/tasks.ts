// Lints docs/tasks/*.md front matter (format in docs/tasks/README.md) and builds the board.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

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

export function readTasks(root: string): { tasks: Task[]; errors: string[] } {
  const dir = join(root, 'docs', 'tasks');
  const errors: string[] = [];
  const tasks: Task[] = [];
  if (!existsSync(dir)) return { tasks, errors };
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.md') || file === 'README.md') continue;
    const where = `docs/tasks/${file}`;
    const raw = readFileSync(join(dir, file), 'utf8');
    const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw);
    if (!m) {
      errors.push(`${where}: missing front matter between --- lines`);
      continue;
    }
    let fm: Record<string, unknown>;
    try {
      fm = parse(m[1] ?? '') as Record<string, unknown>;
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
    const t = fm as unknown as Task;
    const id = file.slice(0, -3);
    if (t.id !== id) errors.push(`${where}: id '${String(t.id)}' must match the file name '${id}'`);
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) errors.push(`${where}: id must be kebab-case`);
    if (typeof t.title !== 'string' || !t.title) errors.push(`${where}: title is required`);
    if (typeof t.milestone !== 'string') errors.push(`${where}: milestone is required`);
    if (!Number.isInteger(t.wave) || t.wave < 0)
      errors.push(`${where}: wave must be a whole number`);
    if (typeof t.package !== 'string') errors.push(`${where}: package is required`);
    if (!Array.isArray(t.owns) || t.owns.length === 0)
      errors.push(`${where}: owns must list files or folders`);
    if (!Array.isArray(t.depends_on) || t.depends_on.some((d) => typeof d !== 'string')) {
      errors.push(`${where}: depends_on must be a list of task ids (may be empty)`);
      t.depends_on = [];
    }
    if (typeof t.critical_path !== 'boolean')
      errors.push(`${where}: critical_path must be true or false`);
    if (!['S', 'M', 'L'].includes(t.size)) errors.push(`${where}: size must be S, M or L`);
    if ('status' in fm)
      errors.push(`${where}: no status field; status lives on the issue and the PR`);
    for (const s of REQUIRED_SECTIONS) {
      if (!(m[2] ?? '').includes(s)) errors.push(`${where}: missing section '${s}'`);
    }
    tasks.push(t);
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
