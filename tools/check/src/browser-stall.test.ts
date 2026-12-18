import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runStreaming } from './run-check.ts';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn,
}));

const limit = 8 * 60_000;
function fixture(browser = true) {
  const child = Object.assign(new EventEmitter(), {
    pid: 12345,
    unref: vi.fn(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  spawn.mockReturnValue(child);
  const controller = new AbortController();
  const result = runStreaming('fixture', 'node', [], {}, browser ? controller.signal : undefined);
  return { child, controller, result };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(process, 'kill').mockReturnValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.skipIf(process.platform === 'win32')(
  'bounds silence, not suite duration, and fails even on a late zero exit',
  async () => {
    const { child, result } = fixture();
    expect(spawn).toHaveBeenCalledWith('node', [], expect.objectContaining({ detached: true }));
    vi.advanceTimersByTime(limit - 1);
    child.stdout.write('progress\n');
    vi.advanceTimersByTime(limit - 1);
    child.stderr.write('warning\n');
    vi.advanceTimersByTime(limit - 1);
    expect(process.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(process.kill).toHaveBeenCalledWith(-child.pid, 'SIGKILL');
    child.emit('close', 0);
    await expect(result).rejects.toThrow(/fixture.*no output.*480/);
  },
);

it.skipIf(process.platform === 'win32')(
  'does not orphan a detached browser command on cancellation',
  async () => {
    const { child, controller, result } = fixture();
    controller.abort();
    expect(process.kill).toHaveBeenCalledWith(-child.pid, 'SIGKILL');
    child.emit('close', null);
    await expect(result).rejects.toThrow(/aborted/i);
  },
);

it('disarms on success and leaves non-browser phases unbounded', async () => {
  for (const browser of [true, false]) {
    const { child, controller, result } = fixture(browser);
    if (!browser) vi.advanceTimersByTime(limit);
    child.emit('close', 0);
    await expect(result).resolves.toMatchObject({ ok: true });
    controller.abort();
    vi.advanceTimersByTime(limit);
  }
  expect(process.kill).not.toHaveBeenCalled();
});
