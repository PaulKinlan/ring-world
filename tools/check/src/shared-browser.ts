// Shared Playwright Chromium BrowserServer launch policy for `pnpm check` (#5615).
// Mirrors `@arcward/testkit` (`packages/testkit/src/browser.ts` and
// `packages/testkit/src/browser-parallelism.ts`) without adding a workspace dependency
// to `@arcward/tool-check`; `checkSharedBrowserSync` enforces ongoing parity.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regexMayStart, trailingCodeTail } from './determinism.ts';
import { readSnapshotText } from './snapshot.ts';

interface LinuxRenderDeviceProbe {
  readonly exists?: (path: string) => boolean;
  readonly readdir?: (path: string) => string[];
  readonly readText?: (path: string) => string;
}

interface SharedBrowserLaunchPolicyOptions {
  readonly executablePath?: string;
  readonly platform?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly hasHardwareRenderDevice?: () => boolean;
}

interface SharedBrowserLaunchOptions {
  readonly host: '127.0.0.1';
  readonly headless: true;
  readonly executablePath?: string;
  readonly channel?: 'chromium';
  readonly args: string[];
}

export interface SharedBrowserHandle {
  readonly wsEndpoint: string;
  close(): Promise<void>;
}

interface SharedBrowserStartResult {
  readonly handle: SharedBrowserHandle | null;
  readonly skippedReason?: string;
}

interface PlaywrightBrowserServerLike {
  wsEndpoint(): string;
  close(): Promise<void>;
}

interface StartSharedBrowserOptions extends SharedBrowserLaunchPolicyOptions {
  readonly launchServer?: (
    options: SharedBrowserLaunchOptions,
  ) => Promise<PlaywrightBrowserServerLike>;
}

function ownEnvString(
  env: Readonly<Record<string, string | undefined>> | null | undefined,
  key: string,
): string {
  if (!env || typeof env !== 'object' || Array.isArray(env) || !Object.hasOwn(env, key)) {
    return '';
  }
  const raw = env[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Probes Linux `/dev/nvidiactl` and `/dev/dri/renderD*` sysfs PCI vendor nodes to distinguish
 * workstations with a real GPU from containers/VMs exposing only virtual (`0x1af4`) or software
 * rendering nodes. Mirrors `@arcward/testkit`'s `detectLinuxHardwareRenderDevice`.
 */
export function detectLinuxHardwareRenderDevice(probe: LinuxRenderDeviceProbe = {}): boolean {
  const pathExists = probe.exists ?? existsSync;
  const listDir = probe.readdir ?? ((dir: string) => readdirSync(dir));
  const readText = probe.readText ?? ((file: string) => readFileSync(file, 'utf8'));

  try {
    if (pathExists('/dev/nvidiactl')) return true;
    if (!pathExists('/dev/dri')) return false;
    for (const entry of listDir('/dev/dri')) {
      if (!entry.startsWith('renderD')) continue;
      const vendorPath = join('/sys/class/drm', entry, 'device/vendor');
      if (!pathExists(vendorPath)) continue;
      const vendor = readText(vendorPath).trim().toLowerCase();
      if (vendor && vendor !== '0x0000' && vendor !== '0x1af4') {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Chromium WebGPU launch flags per host OS, matching `@arcward/testkit`'s `webgpuLaunchArgs`:
 * - Linux uses ANGLE on Vulkan and selects `--use-vulkan=swiftshader` when no hardware render
 *   device is detected and neither `VK_DRIVER_FILES` nor `VK_ICD_FILENAMES` is set (#5591, #5615).
 * - macOS and other non-Linux hosts use their native backend (`--enable-unsafe-webgpu` only).
 */
export function sharedWebgpuLaunchArgs(
  options: Omit<SharedBrowserLaunchPolicyOptions, 'executablePath'> = {},
): string[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (platform === 'linux') {
    const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan'];
    const hasHw = options.hasHardwareRenderDevice ?? (() => detectLinuxHardwareRenderDevice());
    if (
      !ownEnvString(env, 'VK_DRIVER_FILES') &&
      !ownEnvString(env, 'VK_ICD_FILENAMES') &&
      !hasHw()
    ) {
      args.push('--use-vulkan=swiftshader');
    }
    return args;
  }
  return ['--enable-unsafe-webgpu'];
}

/**
 * Playwright `chromium.launchServer()` options for `pnpm check`'s shared Chromium server,
 * matching `@arcward/testkit`'s `webgpuLaunchOptions` plus IPv4 loopback binding (`127.0.0.1`).
 */
export function sharedBrowserLaunchOptions(
  options: SharedBrowserLaunchPolicyOptions = {},
): SharedBrowserLaunchOptions {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const rawExecutable =
    options.executablePath !== undefined
      ? options.executablePath
      : ownEnvString(env, 'ARCWARD_CHROMIUM');
  const trimmedExecutable = typeof rawExecutable === 'string' ? rawExecutable.trim() : '';
  return {
    // Bind IPv4 loopback explicitly: Playwright's default `::1` bind stalls Vitest browser
    // connect/openPage for 5–30 s per package on macOS.
    host: '127.0.0.1',
    headless: true,
    ...(trimmedExecutable
      ? { executablePath: trimmedExecutable }
      : platform === 'darwin'
        ? { channel: 'chromium' as const }
        : {}),
    args: sharedWebgpuLaunchArgs({
      platform,
      env,
      ...(options.hasHardwareRenderDevice
        ? { hasHardwareRenderDevice: options.hasHardwareRenderDevice }
        : {}),
    }),
  };
}

/**
 * Starts one shared Playwright Chromium server (`ARCWARD_BROWSER_WS_ENDPOINT`) so multiple
 * workspace packages running `test:browser` reuse one browser + GPU process instead of
 * spawning Chromium per package. Gracefully returns `handle: null` if unavailable (e.g. sandbox).
 */
export async function startSharedBrowserServer(
  options: StartSharedBrowserOptions = {},
): Promise<SharedBrowserStartResult> {
  try {
    const launchOpts = sharedBrowserLaunchOptions(options);
    const launchServer =
      options.launchServer ??
      (async (opts: SharedBrowserLaunchOptions) => {
        const pw = await import('playwright');
        return pw.chromium.launchServer(opts);
      });
    const server = await launchServer(launchOpts);
    const wsEndpoint = server.wsEndpoint();
    let closed = false;
    return {
      handle: {
        wsEndpoint,
        async close() {
          if (closed) return;
          closed = true;
          try {
            await server.close();
          } catch {
            // Best-effort browser server shutdown.
          }
        },
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      handle: null,
      skippedReason: msg.split('\n')[0] ?? 'unavailable',
    };
  }
}

function stripCommentsPreserveStrings(src: string): string {
  const parts: string[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src.charCodeAt(i);
    if (ch === 0x27 || ch === 0x22 || ch === 0x60) {
      const start = i;
      i++;
      while (i < n) {
        const sc = src.charCodeAt(i);
        if (sc === 0x5c && i + 1 < n) {
          i += 2;
          continue;
        }
        i++;
        if (sc === ch) break;
      }
      parts.push(src.slice(start, i));
    } else if (ch === 0x2f) {
      const next = src.charCodeAt(i + 1);
      if (next === 0x2f) {
        const nl = src.indexOf('\n', i + 2);
        if (nl === -1) break;
        parts.push('\n');
        i = nl + 1;
      } else if (next === 0x2a) {
        const end = src.indexOf('*/', i + 2);
        if (end === -1) break;
        parts.push(' ');
        i = end + 2;
      } else if (regexMayStart(trailingCodeTail(parts))) {
        i++;
        let inClass = false;
        while (i < n && src.charCodeAt(i) !== 0x0a && (inClass || src.charCodeAt(i) !== 0x2f)) {
          const rc = src.charCodeAt(i);
          if (rc === 0x5c && i + 1 < n && src.charCodeAt(i + 1) !== 0x0a) {
            i += 2;
            continue;
          }
          if (rc === 0x5b) inClass = true;
          else if (rc === 0x5d) inClass = false;
          i++;
        }
        if (i < n && src.charCodeAt(i) === 0x2f) i++;
        parts.push('_');
      } else {
        parts.push('/');
        i++;
      }
    } else {
      const start = i;
      i++;
      while (i < n) {
        const c = src.charCodeAt(i);
        if (c === 0x2f || c === 0x27 || c === 0x22 || c === 0x60) break;
        i++;
      }
      parts.push(src.slice(start, i));
    }
  }
  return parts.join('');
}

function extractTopLevelFunctionSlice(stripped: string, fnName: string): string | null {
  const startRe = new RegExp(`(?:^|\\n)(?:export\\s+)?(?:async\\s+)?function\\s+${fnName}\\s*\\(`);
  const startMatch = startRe.exec(stripped);
  if (!startMatch) return null;
  const startIdx = startMatch.index;
  const afterHeader = startIdx + startMatch[0].length;
  const nextDeclRe = /\n(?:export\s+|(?:async\s+)?function\s+|const\s+|interface\s+|type\s+)/g;
  nextDeclRe.lastIndex = afterHeader;
  const nextMatch = nextDeclRe.exec(stripped);
  return stripped.slice(startIdx, nextMatch ? nextMatch.index : stripped.length);
}

function extractSortedMatches(text: string, re: RegExp): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(re)) {
    const token = m[1] ?? m[0];
    if (token) found.add(token);
  }
  return [...found].sort();
}

function extractStringLiterals(text: string): string[] {
  return extractSortedMatches(text, /['"]([^'"\n]+)['"]/g);
}

function compareTokenLists(
  label: string,
  testkitTokens: readonly string[],
  checkTokens: readonly string[],
  errors: string[],
): void {
  const a = testkitTokens.join(', ');
  const b = checkTokens.join(', ');
  if (a !== b) {
    errors.push(
      `shared-browser-sync: ${label} diverged between packages/testkit ([${a}]) and tools/check/src/shared-browser.ts ([${b}])`,
    );
  }
}

/**
 * Verifies `tools/check/src/shared-browser.ts` stays in exact sync with
 * `packages/testkit/src/browser.ts` and `packages/testkit/src/browser-parallelism.ts`
 * so `pnpm check`'s shared Chromium BrowserServer never drifts from testkit (#5615).
 */
export function checkSharedBrowserSync(root: string): string[] {
  const testkitBrowserPath = join(root, 'packages/testkit/src/browser.ts');
  const testkitParallelismPath = join(root, 'packages/testkit/src/browser-parallelism.ts');
  const sharedBrowserPath = join(root, 'tools/check/src/shared-browser.ts');
  if (
    !existsSync(testkitBrowserPath) ||
    !existsSync(testkitParallelismPath) ||
    !existsSync(sharedBrowserPath)
  ) {
    return [];
  }

  const testkitBrowser = stripCommentsPreserveStrings(readSnapshotText(testkitBrowserPath));
  const testkitParallelism = stripCommentsPreserveStrings(readSnapshotText(testkitParallelismPath));
  const sharedBrowser = stripCommentsPreserveStrings(readSnapshotText(sharedBrowserPath));

  const tkArgs = extractTopLevelFunctionSlice(testkitBrowser, 'webgpuLaunchArgs');
  const tkOpts = extractTopLevelFunctionSlice(testkitBrowser, 'webgpuLaunchOptions');
  const tkProbe = extractTopLevelFunctionSlice(
    testkitParallelism,
    'detectLinuxHardwareRenderDevice',
  );

  const ckArgs = extractTopLevelFunctionSlice(sharedBrowser, 'sharedWebgpuLaunchArgs');
  const ckOpts = extractTopLevelFunctionSlice(sharedBrowser, 'sharedBrowserLaunchOptions');
  const ckProbe = extractTopLevelFunctionSlice(sharedBrowser, 'detectLinuxHardwareRenderDevice');

  const errors: string[] = [];
  if (!tkArgs || !tkOpts || !tkProbe || !ckArgs || !ckOpts || !ckProbe) {
    errors.push(
      'shared-browser-sync: unable to locate webgpuLaunchArgs/webgpuLaunchOptions/detectLinuxHardwareRenderDevice in testkit or tools/check/src/shared-browser.ts',
    );
    return errors;
  }

  const cliFlagRe = /['"](--[A-Za-z0-9_.,:=/-]+)['"]/g;
  compareTokenLists(
    'Chromium WebGPU CLI flags',
    extractSortedMatches(tkArgs, cliFlagRe),
    extractSortedMatches(ckArgs, cliFlagRe),
    errors,
  );

  const envVarRe =
    /\b(?:process\.env\.|process\.env\[['"]|ownEnvString\([^,]+,\s*['"])([A-Z][A-Z0-9_]+)/g;
  compareTokenLists(
    'launch env overrides',
    extractSortedMatches(`${tkArgs}\n${tkOpts}`, envVarRe),
    extractSortedMatches(`${ckArgs}\n${ckOpts}`, envVarRe),
    errors,
  );

  const channelRe = /channel:\s*['"]([a-z0-9-]+)['"]/g;
  compareTokenLists(
    'macOS channel selection',
    extractSortedMatches(tkOpts, channelRe),
    extractSortedMatches(ckOpts, channelRe),
    errors,
  );

  const probeLiterals = (slice: string) =>
    extractStringLiterals(slice).filter(
      (s) =>
        s.startsWith('/dev/') ||
        s.startsWith('/sys/') ||
        s === 'renderD' ||
        s === 'device/vendor' ||
        /^0x[0-9a-f]+$/i.test(s),
    );
  compareTokenLists(
    'Linux hardware render device probe',
    probeLiterals(tkProbe),
    probeLiterals(ckProbe),
    errors,
  );

  return errors;
}
