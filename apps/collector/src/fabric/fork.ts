// What `/_fabric/fork` says, and the script it hands out to copy the repository without git.

export function forkText(origin: string): string {
  const base = `${origin}/_fabric/fork`;
  return `Run your own copy of Arcward

You need Node 22 or later and pnpm.

  curl -fsS ${base}/copy.mjs -o copy.mjs
  node copy.mjs my-arcward
  cd my-arcward
  git init -b main && git add -A && git commit -m "Copy of Arcward"
  pnpm install --frozen-lockfile
  pnpm dev

The script is short: read it before you run it. It downloads the files this site was built from and
writes them into a new folder. Work logs, operations notes, screenshots and git history are not included.

The licence is Apache-2.0 (the LICENSE file), except where a model or texture folder names its own.

To deploy it to your own Cloudflare account, change these in apps/collector/wrangler.jsonc first:
the Worker name, the D1 database ids, the R2 bucket names, ACCESS_TEAM_DOMAIN and ACCESS_AUD.
`;
}

export function copyScript(origin: string): string {
  return `// Copies the source of ${origin} into a new folder. Usage: node copy.mjs <folder>
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';

const site = ${JSON.stringify(origin)};
const target = resolve(process.argv[2] ?? 'arcward');
if (existsSync(target)) throw new Error(target + ' already exists');

async function get(path) {
  const res = await fetch(new URL(path, site));
  if (!res.ok) throw new Error(path + ' answered ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}
function save(path, data) {
  const file = resolve(target, path);
  if (!file.startsWith(target + sep)) throw new Error('Unsafe path ' + path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}
async function each(items, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length) await work(queue.shift());
  }));
}

const { version, bundles, assets, files } = JSON.parse(await get('/_fabric/fork/manifest.json'));
await each(Array(bundles).keys(), async (n) => {
  const bundle = JSON.parse(gunzipSync(await get('/_fabric/fork/bundle/' + n)));
  for (const [path, entry] of Object.entries(bundle)) {
    const data = 'text' in entry ? Buffer.from(entry.text) : Buffer.from(entry.base64, 'base64');
    if (files[path] && createHash('sha256').update(data).digest('hex') !== files[path]) {
      throw new Error(path + ' does not match its hash. The site may have just been updated: try again.');
    }
    save(path, data);
  }
});
await each(Object.entries(assets), async ([path, url]) => save(path, await get(url)));
console.log('Copied version ' + version + ' to ' + target);
`;
}
