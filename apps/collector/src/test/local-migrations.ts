import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPlatformProxy, unstable_readConfig, unstable_splitSqlQuery } from 'wrangler';

const collector = join(import.meta.dirname, '..', '..');

// Fresh test state only. Wrangler's local migrations apply starts and disposes a
// Miniflare runtime for every file. Keep its SQL splitter and one atomic D1 batch
// per migration, but reuse one local runtime for the entire template (#7414).
export async function applyLocalD1Migrations(state: string, directory?: string): Promise<void> {
  // Load just OBS_DB: a bindings-only proxy cannot export the Worker's DO classes.
  const config = unstable_readConfig({ config: join(collector, 'wrangler.jsonc') });
  const binding = config.d1_databases.find(
    (entry: { binding: string }) => entry.binding === 'OBS_DB',
  );
  if (!binding || binding.migrations_pattern || binding.migrations_table) {
    throw new Error('Expected OBS_DB with the default migration pattern and ledger');
  }
  const migrations = directory ?? join(collector, binding.migrations_dir ?? 'migrations');
  mkdirSync(state, { recursive: true });
  const configPath = join(state, 'wrangler.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      compatibility_date: config.compatibility_date,
      d1_databases: [binding],
    }),
  );
  const proxy = await getPlatformProxy<{ OBS_DB: D1Database }>({
    configPath,
    persist: { path: join(state, 'v3') },
    remoteBindings: false,
  });
  try {
    const db = proxy.env.OBS_DB;
    await db
      .prepare(`CREATE TABLE d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
    )`)
      .run();
    // Collector migrations are flat, ISO-date-prefixed SQL files.
    const files = readdirSync(migrations)
      .filter((name) => !name.startsWith('.') && name.endsWith('.sql'))
      .sort();
    if (!files.length) throw new Error(`No D1 migrations in ${migrations}`);
    for (const name of files) {
      try {
        const sql = readFileSync(join(migrations, name), 'utf8');
        // Split with the ledger insert appended, as the CLI does (including
        // rejecting a missing final statement delimiter).
        const queries = unstable_splitSqlQuery(
          `${sql}\nINSERT INTO d1_migrations (name) VALUES (?);`,
        );
        const insert = queries.pop();
        if (!insert) throw new Error('Missing migration ledger insert');
        await db.batch([
          ...queries.map((query) => db.prepare(query)),
          db.prepare(insert).bind(name),
        ]);
      } catch (cause) {
        throw new Error(`D1 migration ${name}: ${String(cause)}`, { cause });
      }
    }
  } finally {
    await proxy.dispose();
  }
}
