// Unified /admin/perf Command Center UI and /admin/api/perf/center aggregator (#5448).
import { FRAME_BUDGET_MS, GPU_PASS_BUDGETS_MS } from '@arcward/core';
import type { Env } from '../env.ts';
import {
  type AnalyticsEngineConfig,
  type AnalyticsPerfByBuildRow,
  hasAnalyticsEngineConfig,
  queryAnalyticsCounts,
  queryAnalyticsPerfByBuild,
} from '../lib/analytics-sql.ts';
import { json, methodNotAllowed, parseRequestUrl } from '../lib/body.ts';
import { telemetryDb, telemetryPreviewDb } from '../lib/d1.ts';
import { parseTime, telemetryJson } from './admin-api.ts';

export const ADMIN_PERF_PATH = '/admin/perf';
export const ADMIN_PERF_CENTER_API_PATH = '/admin/api/perf/center';
const DEFAULT_FRAME_BUDGET_MS = FRAME_BUDGET_MS.total;
const REGRESSION_THRESHOLD_PCT = 5;

type PerfGroupBy = 'build' | 'gpu' | 'device';

interface PerfCenterQuery {
  readonly db: 'prod' | 'preview';
  readonly since?: number;
  readonly limit: number;
  readonly build?: string;
  readonly gpu?: string;
  readonly deviceClass?: string;
  readonly groupBy: PerfGroupBy;
  readonly session?: string;
}

interface PerfBuildSlice {
  readonly key: string;
  readonly build: string;
  readonly deviceClass: string;
  readonly gpuVendor: string;
  readonly samples: number;
  readonly fpsP50: number;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
  readonly frameP99Ms: number;
  readonly longFrameShare: number;
  readonly downshiftRate: number;
  readonly coldBootMs: number | null;
  readonly regressionPct: number | null;
  readonly regressed: boolean;
}

interface ColdBootWaterfallStage {
  readonly stage: string;
  readonly samples: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

interface GpuPassTimingRow {
  readonly pass: string;
  readonly samples: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly budgetMs: number;
  readonly overBudget: boolean;
}

interface QualityDownshiftSummary {
  readonly totalDownshifts: number;
  readonly pressureEvents: number;
  readonly downshiftRate: number;
}

interface PerfRunSummaryRow {
  readonly id: string;
  readonly received_at: number;
  readonly build: string;
  readonly source: string;
  readonly device_class: string;
  readonly gpu_vendor: string;
  readonly gpu_arch: string;
  readonly scene_id: string;
  readonly quality: string;
  readonly fps_p50: number;
  readonly frame_p50_ms: number;
  readonly frame_p95_ms: number;
  readonly frame_p99_ms: number;
  readonly worst_ms: number;
  readonly over20_ratio: number;
  readonly cold_boot_ms: number | null;
}

interface PerfCommandCenterResponse {
  readonly db: 'prod' | 'preview';
  readonly source: 'analytics-engine' | 'd1';
  readonly groupBy: PerfGroupBy;
  readonly frameBudgetMs: number;
  readonly gpuBudgetMs: number;
  readonly builds: PerfBuildSlice[];
  readonly coldBootWaterfall: ColdBootWaterfallStage[];
  readonly gpuPasses: GpuPassTimingRow[];
  readonly qualityDownshifts: QualityDownshiftSummary;
  readonly recentRuns: PerfRunSummaryRow[];
}

interface RawHistRow {
  received_at?: number;
  thread: string;
  name: string;
  build: string;
  gpu: string;
  count: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

interface RawCountRow {
  name: string;
  build: string;
  value: number;
}

interface SliceAcc {
  build: string;
  gpuVendor: string;
  deviceClass: string;
  samples: number;
  p50Weighted: number;
  p95Max: number;
  p99Max: number;
  longWeighted: number;
  longDenom: number;
  downshifts: number;
  coldBootSum: number;
  coldBootCount: number;
  firstSeen: number;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

function resolvePassBudgetMs(metricName: string): number {
  const pass = metricName.startsWith('gpu.') ? metricName.slice(4) : metricName;
  const budgets = GPU_PASS_BUDGETS_MS.laptop as unknown as Record<string, number>;
  const hit = Object.hasOwn(budgets, pass) ? budgets[pass] : undefined;
  return typeof hit === 'number' && Number.isFinite(hit) ? hit : FRAME_BUDGET_MS.gpu;
}

function estimateLongFrameShare(p50: number, p95: number, p99: number, max: number): number {
  if (max <= DEFAULT_FRAME_BUDGET_MS) return 0;
  if (p50 >= DEFAULT_FRAME_BUDGET_MS) return 0.5;
  if (p95 >= DEFAULT_FRAME_BUDGET_MS) {
    const span = Math.max(0.01, p95 - p50);
    return 0.05 + 0.45 * Math.max(0, (p95 - DEFAULT_FRAME_BUDGET_MS) / span);
  }
  if (p99 >= DEFAULT_FRAME_BUDGET_MS) return 0.02;
  return 0.005;
}

function buildAeConfig(env: Env): AnalyticsEngineConfig | undefined {
  if (!hasAnalyticsEngineConfig(env)) return undefined;
  return {
    accountId: String(env.CF_ACCOUNT_ID ?? '').trim(),
    apiToken: String(env.AE_API_TOKEN ?? '').trim(),
    ...(typeof env.AE_DATASET === 'string' && env.AE_DATASET.trim()
      ? { dataset: env.AE_DATASET.trim() }
      : {}),
  };
}

async function safeAll<T>(
  db: D1Database,
  sql: string,
  params: readonly (string | number)[],
): Promise<T[]> {
  try {
    return (
      await db
        .prepare(sql)
        .bind(...params)
        .all<T>()
    ).results;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('no such table')) return [];
    throw err;
  }
}

function buildFilterClause(
  filters: ReadonlyArray<readonly [string, string | number | undefined]>,
): { whereSql: string; params: (string | number)[] } {
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  for (const [sql, val] of filters) {
    if (val !== undefined) {
      clauses.push(sql);
      params.push(val);
    }
  }
  return { whereSql: clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '', params };
}

async function queryD1Telemetry(db: D1Database, q: PerfCenterQuery) {
  const h = buildFilterClause([
    ['received_at >= ?', q.since],
    ['build = ?', q.build],
    ['gpu = ?', q.gpu],
  ]);
  const hists = await safeAll<RawHistRow>(
    db,
    `SELECT received_at, thread, name, COALESCE(build, 'unknown') AS build, COALESCE(gpu, 'unknown') AS gpu, count, p50, p95, p99, max FROM hists${h.whereSql} ORDER BY received_at DESC LIMIT ?`,
    [...h.params, Math.min(2000, q.limit * 20)],
  );
  const c = buildFilterClause([
    ['received_at >= ?', q.since],
    ['build = ?', q.build],
  ]);
  const extra = c.whereSql ? `${c.whereSql} AND ` : ' WHERE ';
  const counts = await safeAll<RawCountRow>(
    db,
    `SELECT name, COALESCE(build, 'unknown') AS build, value FROM counts${extra}(name = 'quality.downshift' OR name LIKE 'pressure.%') ORDER BY received_at DESC LIMIT 1000`,
    c.params,
  );
  return { hists, counts };
}

async function queryPerfRuns(db: D1Database, q: PerfCenterQuery): Promise<PerfRunSummaryRow[]> {
  const w = buildFilterClause([
    ['received_at >= ?', q.since],
    ['build = ?', q.build],
    ['gpu_vendor = ?', q.gpu],
    ['device_class = ?', q.deviceClass],
  ]);
  return safeAll<PerfRunSummaryRow>(
    db,
    `SELECT id, received_at, build, source, device_class, gpu_vendor, gpu_arch, scene_id, quality, fps_p50, frame_p50_ms, frame_p95_ms, frame_p99_ms, worst_ms, over20_ratio, cold_boot_ms FROM perf_runs${w.whereSql} ORDER BY received_at DESC LIMIT ?`,
    [...w.params, q.limit],
  );
}

function sliceKey(groupBy: PerfGroupBy, build: string, gpu: string, deviceClass: string): string {
  if (groupBy === 'gpu') return gpu || 'unknown';
  if (groupBy === 'device') return deviceClass || 'unknown';
  return build || 'unknown';
}

function emptySlice(
  build: string,
  gpuVendor: string,
  deviceClass: string,
  firstSeen: number,
): SliceAcc {
  return {
    build: build || 'unknown',
    gpuVendor: gpuVendor || 'unknown',
    deviceClass: deviceClass || 'unknown',
    samples: 0,
    p50Weighted: 0,
    p95Max: 0,
    p99Max: 0,
    longWeighted: 0,
    longDenom: 0,
    downshifts: 0,
    coldBootSum: 0,
    coldBootCount: 0,
    firstSeen,
  };
}

function getOrCreateAcc(
  map: Map<string, SliceAcc>,
  key: string,
  build: string,
  gpu: string,
  dev: string,
  ts: number,
): SliceAcc {
  let acc = map.get(key);
  if (!acc) {
    acc = emptySlice(build, gpu, dev, ts);
    map.set(key, acc);
  } else if (ts > 0 && (acc.firstSeen === 0 || ts < acc.firstSeen)) {
    acc.firstSeen = ts;
  }
  return acc;
}

function aggregateCenter(
  hists: readonly RawHistRow[],
  counts: readonly RawCountRow[],
  runs: readonly PerfRunSummaryRow[],
  q: PerfCenterQuery,
  source: 'analytics-engine' | 'd1',
): PerfCommandCenterResponse {
  const sliceMap = new Map<string, SliceAcc>();
  const bootMap = new Map<
    string,
    { samples: number; p50Sum: number; p95Max: number; max: number }
  >();
  const gpuMap = new Map<string, { samples: number; p50Sum: number; p95Max: number }>();

  let totalDownshifts = 0;
  let pressureEvents = 0;
  const downshiftsByBuild = new Map<string, number>();

  for (const c of counts) {
    const val = Number.isFinite(c.value) ? Math.max(0, c.value) : 0;
    if (c.name === 'quality.downshift') {
      totalDownshifts += val;
      downshiftsByBuild.set(c.build, (downshiftsByBuild.get(c.build) ?? 0) + val);
    } else if (c.name.startsWith('pressure.')) {
      pressureEvents += val;
    }
  }

  for (const h of hists) {
    if (h.name.startsWith('boot.') || h.name.startsWith('nav.')) {
      const b = bootMap.get(h.name) ?? { samples: 0, p50Sum: 0, p95Max: 0, max: 0 };
      const cnt = Math.max(1, h.count);
      b.samples += cnt;
      b.p50Sum += h.p50 * cnt;
      if (h.p95 > b.p95Max) b.p95Max = h.p95;
      if (h.max > b.max) b.max = h.max;
      bootMap.set(h.name, b);
      continue;
    }
    if (h.name.startsWith('gpu.') && h.name !== 'gpu.frame') {
      const g = gpuMap.get(h.name) ?? { samples: 0, p50Sum: 0, p95Max: 0 };
      const cnt = Math.max(1, h.count);
      g.samples += cnt;
      g.p50Sum += h.p50 * cnt;
      if (h.p95 > g.p95Max) g.p95Max = h.p95;
      gpuMap.set(h.name, g);
      continue;
    }
    if (h.name !== 'render.interval' && h.name !== 'render.frame' && h.name !== 'frame') continue;

    const devClass = 'unknown';
    if (q.deviceClass && q.deviceClass !== devClass) continue;
    const key = sliceKey(q.groupBy, h.build, h.gpu, devClass);
    const acc = getOrCreateAcc(sliceMap, key, h.build, h.gpu, devClass, h.received_at ?? 0);
    const cnt = Math.max(1, h.count);
    acc.samples += cnt;
    acc.p50Weighted += h.p50 * cnt;
    if (h.p95 > acc.p95Max) acc.p95Max = h.p95;
    if (h.p99 > acc.p99Max) acc.p99Max = h.p99;
    acc.longWeighted += estimateLongFrameShare(h.p50, h.p95, h.p99, h.max) * cnt;
    acc.longDenom += cnt;
  }

  for (const run of runs) {
    const key = sliceKey(q.groupBy, run.build, run.gpu_vendor, run.device_class);
    const acc = getOrCreateAcc(
      sliceMap,
      key,
      run.build,
      run.gpu_vendor,
      run.device_class,
      run.received_at,
    );
    const synthCount = Math.max(1, Math.round(run.fps_p50 * 30));
    acc.samples += synthCount;
    acc.p50Weighted += run.frame_p50_ms * synthCount;
    if (run.frame_p95_ms > acc.p95Max) acc.p95Max = run.frame_p95_ms;
    if (run.frame_p99_ms > acc.p99Max) acc.p99Max = run.frame_p99_ms;
    acc.longWeighted += run.over20_ratio * synthCount;
    acc.longDenom += synthCount;
    if (run.cold_boot_ms !== null && Number.isFinite(run.cold_boot_ms)) {
      acc.coldBootSum += run.cold_boot_ms;
      acc.coldBootCount += 1;
    }
  }

  for (const [key, acc] of sliceMap) {
    const buildDs = q.groupBy === 'build' ? (downshiftsByBuild.get(key) ?? 0) : 0;
    acc.downshifts += buildDs;
  }

  const orderedEntries = [...sliceMap.entries()].sort((a, b) => a[1].firstSeen - b[1].firstSeen);
  const builds: PerfBuildSlice[] = [];
  let prevP95: number | null = null;
  for (const [key, acc] of orderedEntries) {
    const frameP50Ms = acc.samples > 0 ? r1(acc.p50Weighted / acc.samples) : 0;
    const frameP95Ms = r1(acc.p95Max);
    const regressionPct =
      q.groupBy === 'build' && prevP95 !== null && prevP95 > 0
        ? r1(((frameP95Ms - prevP95) / prevP95) * 100)
        : null;
    if (q.groupBy === 'build' && frameP95Ms > 0) prevP95 = frameP95Ms;

    builds.push({
      key,
      build: acc.build,
      deviceClass: acc.deviceClass,
      gpuVendor: acc.gpuVendor,
      samples: acc.samples,
      fpsP50: frameP50Ms > 0 ? r1(1000 / frameP50Ms) : 0,
      frameP50Ms,
      frameP95Ms,
      frameP99Ms: r1(acc.p99Max),
      longFrameShare: acc.longDenom > 0 ? r3(acc.longWeighted / acc.longDenom) : 0,
      downshiftRate: acc.samples > 0 ? r3((acc.downshifts / acc.samples) * 1000) : 0,
      coldBootMs: acc.coldBootCount > 0 ? r1(acc.coldBootSum / acc.coldBootCount) : null,
      regressionPct,
      regressed: regressionPct !== null && regressionPct > REGRESSION_THRESHOLD_PCT,
    });
  }
  builds.reverse();

  const coldBootWaterfall: ColdBootWaterfallStage[] = [...bootMap.entries()]
    .map(([stage, v]) => ({
      stage,
      samples: v.samples,
      p50Ms: v.samples > 0 ? r1(v.p50Sum / v.samples) : 0,
      p95Ms: r1(v.p95Max),
      maxMs: r1(v.max),
    }))
    .sort((a, b) => a.stage.localeCompare(b.stage));

  const gpuPasses: GpuPassTimingRow[] = [...gpuMap.entries()]
    .map(([pass, v]) => {
      const p95Ms = r1(v.p95Max);
      const budgetMs = resolvePassBudgetMs(pass);
      return {
        pass,
        samples: v.samples,
        p50Ms: v.samples > 0 ? r1(v.p50Sum / v.samples) : 0,
        p95Ms,
        budgetMs,
        overBudget: p95Ms > budgetMs,
      };
    })
    .sort((a, b) => b.p95Ms - a.p95Ms);

  const totalFrames = builds.reduce((sum, b) => sum + b.samples, 0);
  return {
    db: q.db,
    source,
    groupBy: q.groupBy,
    frameBudgetMs: DEFAULT_FRAME_BUDGET_MS,
    gpuBudgetMs: FRAME_BUDGET_MS.gpu,
    builds: builds.slice(0, q.limit),
    coldBootWaterfall,
    gpuPasses,
    qualityDownshifts: {
      totalDownshifts,
      pressureEvents,
      downshiftRate: totalFrames > 0 ? r3((totalDownshifts / totalFrames) * 1000) : 0,
    },
    recentRuns: [...runs],
  };
}

/**
 * Builds commit-correlated Cold-Boot Waterfall, FPS/long-frame percentiles, GPU pass timings,
 * quality downshift rates, and `/_/perf-run` summaries from Analytics Engine (prod) or D1.
 */
export async function buildPerfCommandCenterData(
  db: D1Database,
  env: Env,
  query: PerfCenterQuery,
  fetchFn: typeof fetch = fetch,
): Promise<PerfCommandCenterResponse> {
  const runs = await queryPerfRuns(db, query);
  const cfg = query.db === 'prod' && !query.session ? buildAeConfig(env) : undefined;
  if (cfg) {
    try {
      const baseFilter = {
        ...(query.since !== undefined ? { since: query.since } : {}),
        ...(query.build !== undefined ? { build: query.build } : {}),
        limit: Math.min(1000, Math.max(50, query.limit * 10)),
      };
      const [aePerf, aeDownshift, aePressure] = await Promise.all([
        queryAnalyticsPerfByBuild(cfg, baseFilter, fetchFn),
        queryAnalyticsCounts(cfg, { ...baseFilter, name: 'quality.downshift' }, fetchFn),
        queryAnalyticsCounts(cfg, { ...baseFilter, name: 'pressure.*' }, fetchFn),
      ]);
      const filteredAe: RawHistRow[] = aePerf
        .filter((r: AnalyticsPerfByBuildRow) => !query.gpu || r.gpu === query.gpu)
        .map((r) => ({
          thread: r.thread,
          name: r.name,
          build: r.build || 'unknown',
          gpu: r.gpu || 'unknown',
          count: r.samples,
          p50: r.p50,
          p95: r.p95,
          p99: r.p99,
          max: r.max,
        }));
      const aeCounts: RawCountRow[] = [...aeDownshift, ...aePressure].map((c) => ({
        name: c.name,
        build: c.build || 'unknown',
        value: c.value,
      }));
      return aggregateCenter(filteredAe, aeCounts, runs, query, 'analytics-engine');
    } catch (err) {
      console.error(
        JSON.stringify({
          arcward: 'analytics-engine-fallback',
          endpoint: 'perf/center',
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }
  const d1 = await queryD1Telemetry(db, query);
  return aggregateCenter(d1.hists, d1.counts, runs, query, 'd1');
}

function parsePerfGroupBy(raw: string | null): PerfGroupBy {
  if (!raw || raw === 'build') return 'build';
  if (raw === 'gpu' || raw === 'device') return raw;
  throw new Error('groupBy: expected build, gpu, or device');
}

/** Answers `GET /admin/api/perf/center` and `GET /admin/api/perf?groupBy=...`. */
export async function handleAdminPerfApi(
  request: Request,
  env: Env,
  now = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed();
  }
  const url = parseRequestUrl(request);
  if (!url) return json({ error: 'invalid url' }, 400);
  const p = url.searchParams;
  const dbName = p.get('db') ?? 'prod';
  if (dbName !== 'prod' && dbName !== 'preview') {
    return json({ error: 'db: prod or preview' }, 400);
  }
  const db = dbName === 'prod' ? telemetryDb(env) : telemetryPreviewDb(env);
  if (!db) return json({ error: 'the preview database is readable only from production' }, 400);

  let groupBy: PerfGroupBy;
  let since: number | undefined;
  try {
    groupBy = parsePerfGroupBy(p.get('groupBy'));
    const sinceRaw = p.get('since');
    since = sinceRaw ? parseTime(sinceRaw, now) : undefined;
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'bad request' }, 400);
  }
  const limitRaw = Number(p.get('limit') ?? '50');
  const limit =
    Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(200, Math.floor(limitRaw)) : 50;
  const opt = (k: string) => {
    const v = p.get(k)?.trim();
    return v && !v.includes('\0') && v.length <= 128 ? v : undefined;
  };
  const data = await buildPerfCommandCenterData(
    db,
    env,
    {
      db: dbName,
      since,
      limit,
      groupBy,
      build: opt('build'),
      gpu: opt('gpu'),
      deviceClass: opt('deviceClass'),
      session: opt('session'),
    },
    fetchFn,
  );
  return telemetryJson(data);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Renders the standalone `/admin/perf` Command Center HTML page using safe DOM helpers (`textContent`). */
export function renderAdminPerfPage(who: string, envName: Env['ENV'], nonce?: string): string {
  const styles =
    ':root{color-scheme:dark;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace}body{margin:0;padding:18px 22px 48px;background:#0f1214;color:#e2e6ea}h2{font-size:13px;text-transform:uppercase;letter-spacing:.07em;color:#9aa5b1;margin:22px 0 8px}header{display:flex;flex-wrap:wrap;gap:12px;align-items:baseline;border-bottom:1px solid #242a30;padding-bottom:10px}header b{font-size:15px;color:#f6f8fa}a{color:#7cc4ff;text-decoration:none}a:hover{text-decoration:underline}.controls{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0;align-items:center}select,input,button{background:#161b1e;color:#e2e6ea;border:1px solid #2d353c;padding:4px 8px;border-radius:4px;font:inherit}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:12px 0}.tile{background:#161b1e;border:1px solid #242a30;border-radius:6px;padding:10px 12px}.tile b{display:block;font-size:18px;color:#f6f8fa}.tile span{font-size:11px;color:#9aa5b1}table{width:100%;border-collapse:collapse;margin-top:8px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #1e2328;font-size:12px}th{color:#9aa5b1;font-weight:600}td.num{text-align:right;font-variant-numeric:tabular-nums}tr.warn td{background:rgba(240,90,90,.12);color:#ffb3b3}';
  const script = `const el=(t,a,...c)=>{const n=document.createElement(t);if(a)for(const[k,v]of Object.entries(a))n.setAttribute(k,v);for(const x of c)n.append(typeof x==='string'?document.createTextNode(x):x);return n};const tbl=(cols,rows,rc)=>{if(!rows.length)return el('p',{},'No telemetry rows in window.');return el('table',{},el('thead',{},el('tr',{},...cols.map((c)=>el('th',{},c[1])))),el('tbody',{},...rows.map((r)=>el('tr',rc&&rc(r)?{class:rc(r)}:{},...cols.map((c)=>el('td',c[2]?{class:c[2]}:{},String(r[c[0]]??'')))))))};async function load(){const q=new URLSearchParams({since:document.getElementById('since').value,groupBy:document.getElementById('groupBy').value,db:document.getElementById('db').value});const b=document.getElementById('build').value.trim();if(b)q.set('build',b);const res=await fetch('/admin/api/perf/center?'+q.toString());const d=await res.json();if(!res.ok){document.getElementById('tiles').replaceChildren(el('p',{},d.error||'error'));return}const reg=d.builds.filter((x)=>x.regressed).length;document.getElementById('tiles').replaceChildren(el('div',{class:'tile'},el('b',{},d.source),el('span',{},'Metric Source')),el('div',{class:'tile'},el('b',{},String(d.builds.length)),el('span',{},'Slices ('+d.groupBy+')')),el('div',{class:'tile'},el('b',{},String(reg)),el('span',{},'> 5% p95 Regressions')),el('div',{class:'tile'},el('b',{},String(d.qualityDownshifts.totalDownshifts)),el('span',{},'Quality Downshifts')),el('div',{class:'tile'},el('b',{},String(d.recentRuns.length)),el('span',{},'Phone/Synth Runs')));document.getElementById('builds').replaceChildren(tbl([['key','Slice'],['gpuVendor','GPU'],['deviceClass','Device'],['samples','Samples','num'],['fpsP50','FPS p50','num'],['frameP50Ms','p50 ms','num'],['frameP95Ms','p95 ms','num'],['frameP99Ms','p99 ms','num'],['longFrameShare','>16.6ms','num'],['downshiftRate','Downshift/1k','num'],['regressionPct','Delta p95 %','num']],d.builds,(r)=>r.regressed?'warn':''));document.getElementById('boot').replaceChildren(tbl([['stage','Stage'],['samples','Samples','num'],['p50Ms','p50 ms','num'],['p95Ms','p95 ms','num'],['maxMs','max ms','num']],d.coldBootWaterfall));document.getElementById('gpu').replaceChildren(tbl([['pass','Pass'],['samples','Samples','num'],['p50Ms','p50 ms','num'],['p95Ms','p95 ms','num'],['budgetMs','Budget ms','num']],d.gpuPasses,(r)=>r.overBudget?'warn':''));document.getElementById('runs').replaceChildren(tbl([['build','Build'],['source','Source'],['device_class','Device'],['gpu_vendor','GPU'],['scene_id','Scene'],['quality','Quality'],['fps_p50','FPS','num'],['frame_p95_ms','p95 ms','num'],['cold_boot_ms','Boot ms','num']],d.recentRuns))}document.getElementById('refresh').addEventListener('click',load);for(const id of['since','groupBy','db'])document.getElementById(id).addEventListener('change',load);load();`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>arcward perf command center · ${esc(envName)}</title><style>${styles}</style><body><header><b>arcward perf command center</b><span id="meta">${esc(envName)} · ${esc(who)}</span><a href="/admin#perf">Back to /admin#perf</a></header><div class="controls"><select id="since"><option value="1h">1h</option><option value="24h" selected>24h</option><option value="7d">7d</option><option value="all">all</option></select><select id="groupBy"><option value="build">Commit (build)</option><option value="gpu">GPU Vendor</option><option value="device">Device Class</option></select><select id="db"><option value="prod">prod</option><option value="preview">preview</option></select><input id="build" placeholder="Filter build SHA"><button id="refresh" type="button">Refresh</button></div><div class="tiles" id="tiles"></div><h2>Commit / Hardware Slices (&gt; 5% p95 regression flagged)</h2><div id="builds"></div><h2>Cold-Boot Waterfall (ms)</h2><div id="boot"></div><h2>GPU Pass Timings vs Budget (ms)</h2><div id="gpu"></div><h2>Recent /_/perf-run Device Benchmarks</h2><div id="runs"></div><script type="module"${nonce ? ` nonce="${nonce}"` : ''}>${script}</script></body></html>`;
}
