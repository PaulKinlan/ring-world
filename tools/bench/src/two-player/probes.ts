import type { APIRequestContext } from 'playwright';
import type { freshExchange } from './analyze.ts';
import type {
  CapturedWsConnection,
  ProbeResult,
  TwoPlayerCliOptions,
  WritePolicyDecision,
} from './types.ts';

// A public toggle and shard summary can precede the first game tick. Keep moving
// during warmup: a stationary player need not emit a pose. Arm the exchange timer once.
export async function waitForPoseExchange(
  sockets: readonly CapturedWsConnection[],
  observed: ReturnType<typeof freshExchange>,
  opts: Pick<TwoPlayerCliOptions, 'timeoutMs' | 'poseWaitMs'>,
  pulse: () => Promise<void>,
  now = Date.now,
): Promise<boolean> {
  const readyDeadline = now() + opts.timeoutMs;
  while (!observed(sockets, 'sending')) {
    if (now() >= readyDeadline) return false;
    await pulse();
  }
  const deadline = now() + opts.poseWaitMs;
  while (!observed(sockets)) {
    if (now() >= deadline) return false;
    await pulse();
  }
  return true;
}

export async function timedProbe(run: () => Promise<void>): Promise<ProbeResult> {
  const start = Date.now();
  try {
    await run();
    return { status: 'passed', elapsedMs: Date.now() - start };
  } catch (err) {
    return {
      status: 'failed',
      elapsedMs: Date.now() - start,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

function totals(value: unknown, key: string, stream = false) {
  const doc = value as { ring?: { ringKey?: unknown }; ringKey?: unknown; faults?: unknown };
  if ((stream ? doc?.ringKey : doc?.ring?.ringKey) !== key || !Array.isArray(doc.faults))
    throw new Error('Invalid repair snapshot or ring key');
  const ids = new Set<string>();
  return JSON.stringify(
    doc.faults
      .map((f) => {
        if (
          typeof f?.id !== 'string' ||
          !f.id ||
          ids.has(f.id) ||
          !Number.isSafeInteger(f.workDone) ||
          !Number.isSafeInteger(f.workNeeded) ||
          f.workDone < 0 ||
          f.workNeeded < 1 ||
          f.workDone > f.workNeeded
        )
          throw new Error('Invalid repair totals');
        ids.add(f.id);
        return [f.id, f.workDone, f.workNeeded];
      })
      .sort(),
  );
}

export function checkRepairs(key: string, a: unknown, b: unknown, events: string) {
  const first = events.split(/\r?\n\r?\n/);
  const lines = first[0]?.split(/\r?\n/) ?? [];
  if (
    first.length < 2 ||
    lines
      .filter((l) => l.startsWith('event:'))
      .at(-1)
      ?.slice(6)
      .trim() !== 'snapshot'
  )
    throw new Error('Missing initial repair snapshot event');
  const snapshot: unknown = JSON.parse(
    lines
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5))
      .join('\n'),
  );
  const expected = totals(a, key);
  if (expected !== totals(b, key) || expected !== totals(snapshot, key, true))
    throw new Error('Repair totals differ between players or stream');
}

export async function readRepairs(
  origin: string,
  key: string,
  a: APIRequestContext,
  b: APIRequestContext,
  proofs: Record<string, string | undefined>,
  timeout: number,
) {
  const url = `${origin}/_/w/${encodeURIComponent(key)}/repairs`;
  const read = async (client: APIRequestContext, proof: string | undefined, stream = false) => {
    if (!proof) throw new Error('Missing player ring-spec proof; enable ring-repairs');
    const response = await client.get(url + (stream ? '/events?once=1' : ''), {
      timeout,
      maxRedirects: 0,
      headers: { 'x-arcward-ring-spec': proof },
    });
    if (response.status() !== 200)
      throw new Error(`Repair ${stream ? 'stream' : 'GET'} returned ${response.status()}`);
    if (stream && !response.headers()['content-type']?.startsWith('text/event-stream'))
      throw new Error('Expected repair event stream');
    return response.text();
  };
  const [left, right, events] = await Promise.all([
    read(a, proofs.a),
    read(b, proofs.b),
    read(b, proofs.b, true),
  ]);
  checkRepairs(key, JSON.parse(left), JSON.parse(right), events);
}

export function checkSpectator(status: number, body: unknown, cookie: boolean) {
  if (status !== 403 || (body as { code?: unknown })?.code !== 'read_only' || cookie)
    throw new Error(
      `Expected 403 read_only without Set-Cookie (status ${status}, cookie ${cookie})`,
    );
}

// The collector checks geometry BEFORE authorization. Use its stable Sill Weir v2
// worker-test vector (small, classAtmosphere, ls-8 site +4.6 m), even on faultless rings.
const spec = {
  gen: '1-dev',
  seed: 'd1257431e23b586d',
  ringClass: 'small',
  radiusM: 7843644.519553781,
  widthM: 476522.46476603905,
  circumferenceM: 49283072,
  gravityG: 0.5037307611200958,
  spinMps: 6224.701434490901,
  rotationS: 7917.339091466113,
  star: {
    starClass: 'orange',
    luminositySun: 0.2650255944148185,
    colorRGB: [1, 0.8171162790697675, 0.5848837209302326],
    angularRadiusRad: 0.0067750724864033135,
  },
  light: {
    kind: 'artificial',
    artificial: {
      kind: 'axis-line',
      dayLengthS: 41156.92905761786,
      phase: 5.8799872720430235,
      condition: 0.5,
    },
  },
  oceanFraction: 0.5849743405648041,
  atmosphere: {
    density: 1.0128623367892577,
    tintRGB: [0.3715222848582709, 0.43630652027300953, 1],
    haze: 0.2395670471084304,
  },
  condition: 'failing',
  rimWallHeightM: 456195.2543631196,
  terrainVersion: 2,
};

export async function spectatorProbe(
  policy: WritePolicyDecision,
  origin: string,
  timeout: number,
  request = fetch,
): Promise<ProbeResult> {
  if (!policy.ok || policy.isProduction || policy.mode !== 'write')
    return { status: 'skipped', elapsedMs: 0, reason: policy.reason };
  return timedProbe(async () => {
    const key = encodeURIComponent('1-dev:d1257431e23b586d:31e89f3b6ec5d7af');
    // Node fetch has no browser cookie jar. Never follow a redirect off the approved target.
    const response = await request(`${origin}/_/w/${key}/repairs/ls-8/work`, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
      headers: {
        'Content-Type': 'application/json',
        'x-arcward-ring-spec': Buffer.from(JSON.stringify(spec)).toString('base64url'),
      },
      body: JSON.stringify({
        amount: 4,
        stepIndex: 0,
        clientOpId: 'smoke-spectator',
        playerPos: {
          ts0: 272725,
          s: 25.933333333581686,
          u: -214435.10914471757,
          h: 681.1302060392172,
        },
      }),
    });
    checkSpectator(response.status, await response.json(), response.headers.has('set-cookie'));
  });
}
