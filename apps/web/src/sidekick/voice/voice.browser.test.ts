import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPushToTalk } from './index.ts';

const local = { langs: ['en-GB'], processLocally: true };
const root = document.createElement('div');
const transcript = vi.fn();
const mount = () =>
  createPushToTalk({ root, flags: ['sidekick'], lang: 'en-GB', onTranscript: transcript });
let voice: ReturnType<typeof mount>;
class Recognition {
  static available = vi.fn(async () => 'available');
  static install = vi.fn(async () => true);
  lang = '';
  processLocally = false;
  static current: Recognition;
  start() {
    Recognition.current = this;
  }
  stop = vi.fn();
  abort = vi.fn();
  onend?: () => void;
  onerror?: (event: { error: string }) => void;
  onresult?: (event: unknown) => void;
  result(text: string, isFinal = true) {
    this.onresult?.({ results: [{ isFinal, 0: { transcript: text } }] });
  }
}

beforeEach(() => {
  document.body.append(root);
  vi.stubGlobal('SpeechRecognition', Recognition);
});
afterEach(() => {
  voice?.dispose();
  root.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function button() {
  const control = root.querySelector('button');
  if (!control) throw new Error('Expected voice control');
  return control;
}
function key(type: string, repeat = false) {
  button().dispatchEvent(new KeyboardEvent(type, { key: ' ', repeat }));
}

it('does not probe, mount or speak without the sidekick flag', () => {
  expect(createPushToTalk({ root, flags: [], onTranscript: transcript })).toBeNull();
  expect(Recognition.available).not.toHaveBeenCalled();
  expect(root.childElementCount).toBe(0);
});

it('hides the microphone on missing local support even if a cloud recognizer exists', async () => {
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      static available = Recognition.available;
      start = vi.fn();
    },
  );
  voice = mount();
  await voice?.ready;
  expect(root.querySelector('button')).toBeNull();
  voice?.reply('Still here');
  expect(root.querySelector('output')?.textContent).toBe('Still here');
});

it.each(['unavailable', 'unknown', 'denied'])('fails closed for %s', async (status) => {
  if (status === 'denied') Recognition.available.mockRejectedValueOnce(new Error('policy'));
  else Recognition.available.mockResolvedValueOnce(status);
  voice = mount();
  await voice?.ready;
  expect(root.querySelector('button')).toBeNull();
  expect(Recognition.install).not.toHaveBeenCalled();
});

it('installs only on request and needs a separate hold', async () => {
  Recognition.available.mockResolvedValueOnce('downloadable');
  voice = mount();
  await voice?.ready;
  expect(Recognition.available).toHaveBeenCalledWith(local);
  expect(Recognition.install).not.toHaveBeenCalled();
  expect(button().textContent).toContain('en-GB');
  button().click();
  await vi.waitFor(() => expect(button().textContent).toContain('Hold'));
  expect(Recognition.install).toHaveBeenCalledWith(local);
  expect(button().ariaPressed).toBe('false');
});

it('stops on release and delivers one final command, not interim or stale results', async () => {
  voice = mount();
  await voice?.ready;
  key('keydown');
  const first = Recognition.current;
  key('keydown', true);
  expect(Recognition.current).toBe(first);
  expect(first).toMatchObject({ processLocally: true, lang: 'en-GB' });
  first.result('maybe', false);
  expect(transcript).not.toHaveBeenCalled();
  key('keyup');
  expect(first.stop).toHaveBeenCalledOnce();
  first.result(' stay ');
  first.result('duplicate');
  first.onend?.();
  first.result('late');
  expect(transcript.mock.calls).toEqual([['stay']]);
});

it('aborts on focus loss and teardown; ignores callbacks from cancelled holds', async () => {
  voice = mount();
  await voice?.ready;
  key('keydown');
  const old = Recognition.current;
  window.dispatchEvent(new Event('blur'));
  expect(old.abort).toHaveBeenCalledOnce();
  key('keydown');
  old.result('stale');
  old.onend?.();
  voice?.dispose();
  expect(Recognition.current.abort).toHaveBeenCalledOnce();
  Recognition.current.result('late');
  expect(transcript).not.toHaveBeenCalled();
  expect(root.childElementCount).toBe(0);
});

it('never listens after a failed install or a late install after disposal', async () => {
  Recognition.available.mockResolvedValueOnce('downloading');
  Recognition.install.mockResolvedValueOnce(false);
  voice = mount();
  await voice?.ready;
  button().click();
  await vi.waitFor(() => expect(button().textContent).toContain('Retry'));
  button().click();
  voice?.dispose();
  await Promise.resolve();
  expect(root.childElementCount).toBe(0);
});

it('removes the microphone on permission failure without retrying online', async () => {
  voice = mount();
  await voice?.ready;
  key('keydown');
  Recognition.current.onerror?.({ error: 'not-allowed' });
  expect(root.querySelector('button')).toBeNull();
  Recognition.current.result('late');
  expect(transcript).not.toHaveBeenCalled();
});

it('keeps captions as text and only speaks after opt-in', async () => {
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', { speak, cancel });
  voice = mount();
  await voice?.ready;
  voice?.reply('<b>Stay</b>');
  expect(root.querySelector('output')?.textContent).toBe('<b>Stay</b>');
  expect(speak).not.toHaveBeenCalled();
  root.querySelector('input')?.click();
  voice?.reply('Ready');
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({ lang: 'en-GB', text: 'Ready' }));
  root.querySelector('input')?.click();
  expect(cancel).toHaveBeenCalledOnce();
});
