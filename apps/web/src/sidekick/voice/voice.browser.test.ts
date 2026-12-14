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
  private local = false;
  get processLocally() {
    return this.local;
  }
  set processLocally(value: boolean) {
    this.local = value;
  }
  static current: Recognition;
  start() {
    Recognition.current = this;
  }
  stop = vi.fn();
  abort = vi.fn();
  onstart?: () => void;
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
async function checkSpeech() {
  const control = button();
  control.click();
  await vi.waitFor(() => expect(control.ariaDisabled).toBe('false'), { interval: 1 });
}
function status() {
  return root.querySelector('[role="status"]')?.textContent;
}
function key(type: string, repeat = false) {
  button().dispatchEvent(new KeyboardEvent(type, { key: ' ', repeat }));
}

it('does not probe, mount or speak without the sidekick flag', () => {
  expect(createPushToTalk({ root, flags: [], onTranscript: transcript })).toBeNull();
  expect(Recognition.available).not.toHaveBeenCalled();
  expect(root.childElementCount).toBe(0);
});

it('leaves recognition untouched for text replies and checks once on explicit setup', async () => {
  voice = mount();
  voice?.reply('Hello');
  expect(root.querySelector('output')?.textContent).toBe('Hello');
  expect(Recognition.available).not.toHaveBeenCalled();
  expect(button().textContent).toContain('Check');
  button().focus();
  button().click();
  button().click();
  await vi.waitFor(() => expect(button().textContent).toContain('Hold'));
  expect(Recognition.available).toHaveBeenCalledOnce();
  expect(Recognition.install).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button());
});

it('hides the microphone on missing local support even if a cloud recognizer exists', () => {
  vi.stubGlobal(
    'SpeechRecognition',
    class {
      static available = Recognition.available;
      start = vi.fn();
    },
  );
  voice = mount();
  expect(root.querySelector('button')).toBeNull();
  voice?.reply('Still here');
  expect(root.querySelector('output')?.textContent).toBe('Still here');
});

it.each(['unavailable', 'unknown', 'denied'])('fails closed for %s', async (status) => {
  if (status === 'denied') Recognition.available.mockRejectedValueOnce(new Error('policy'));
  else Recognition.available.mockResolvedValueOnce(status);
  voice = mount();
  button().click();
  await vi.waitFor(() => expect(root.querySelector('button')).toBeNull());
  expect(Recognition.install).not.toHaveBeenCalled();
});

it('ignores a language pack offer arriving after disposal', async () => {
  Recognition.available.mockResolvedValueOnce('downloadable');
  voice = mount();
  const control = button();
  control.click();
  voice?.dispose();
  await Promise.resolve();
  control.click();
  expect(Recognition.install).not.toHaveBeenCalled();
  expect(root.childElementCount).toBe(0);
});

it('installs only on request and needs a separate hold', async () => {
  Recognition.available.mockResolvedValueOnce('downloadable');
  voice = mount();
  await checkSpeech();
  expect(Recognition.available).toHaveBeenCalledWith(local);
  expect(Recognition.install).not.toHaveBeenCalled();
  expect(button().textContent).toContain('en-GB');
  button().focus();
  button().click();
  await vi.waitFor(() => expect(button().textContent).toContain('Hold'));
  expect(Recognition.install).toHaveBeenCalledWith(local);
  expect(button().ariaPressed).toBe('false');
  expect(document.activeElement).toBe(button());
});

it('stops on release and delivers one final command, not interim or stale results', async () => {
  voice = mount();
  await checkSpeech();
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
  await checkSpeech();
  key('keydown');
  const old = Recognition.current;
  window.dispatchEvent(new Event('blur'));
  expect(old.abort).toHaveBeenCalledOnce();
  expect(status()).toContain('cancelled');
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
  await checkSpeech();
  button().click();
  expect(status()).toContain('Setting up');
  await vi.waitFor(() => expect(button().textContent).toContain('Retry'));
  expect(status()).toContain('Setup failed');
  button().click();
  voice?.dispose();
  await Promise.resolve();
  expect(root.childElementCount).toBe(0);
});

it.each([
  ['not-allowed', 'blocked'],
  ['audio-capture', 'Check your microphone'],
  ['network', 'Voice input stopped'],
  ['no-speech', 'hear anything'],
])('keeps focus and explains %s without retrying online', async (error, reason) => {
  voice = mount();
  await checkSpeech();
  button().focus();
  key('keydown');
  const first = Recognition.current;
  first.onerror?.({ error });
  first.onend?.();
  expect(document.activeElement).toBe(button());
  expect(status()).toContain(reason);
  first.result('late');
  expect(transcript).not.toHaveBeenCalled();
  key('keyup');
  key('keydown');
  expect(Recognition.current).not.toBe(first);
  expect(Recognition.current.processLocally).toBe(true);
});

it('keeps the focused button usable if start throws', async () => {
  vi.stubGlobal(
    'SpeechRecognition',
    class extends Recognition {
      override start() {
        throw new Error('capture unavailable');
      }
    },
  );
  voice = mount();
  await checkSpeech();
  button().focus();
  key('keydown');
  expect(document.activeElement).toBe(button());
  expect(status()).toContain('could not start');
});

it('waits for capture, blocks re-holds while finishing and ignores a late start', async () => {
  voice = mount();
  await checkSpeech();
  key('keydown');
  const first = Recognition.current;
  expect(status()).toContain('Starting');
  first.onstart?.();
  expect(status()).toBe('Listening…');
  key('keyup');
  key('keydown');
  expect(Recognition.current).toBe(first);
  expect(button().ariaDisabled).toBe('true');
  expect(status()).toContain('Finishing');
  first.onend?.();
  expect(status()).toContain('hear anything');
  expect(button().ariaDisabled).toBe('false');
  key('keydown');
  key('keyup');
  Recognition.current.onstart?.();
  expect(status()).toContain('Finishing');
});

it('reports playback errors without replacing the reply or reporting deliberate cancellation', () => {
  const speak = vi.fn<(utterance: SpeechSynthesisUtterance) => void>();
  const fail = () => speak.mock.calls.at(-1)?.[0].dispatchEvent(new Event('error'));
  vi.stubGlobal('speechSynthesis', { speak, cancel: fail });
  voice = mount();
  root.querySelector('input')?.click();
  voice?.reply('Ready');
  voice?.reply('Here');
  expect(status()).not.toContain('failed');
  fail();
  expect(status()).toContain('Read-aloud failed');
  expect(root.querySelector('output')?.textContent).toBe('Here');
});

it('keeps read-aloud failure status when recognition ends after a synchronous reply', async () => {
  vi.stubGlobal('speechSynthesis', {
    speak: () => {
      throw new Error('tts unavailable');
    },
    cancel: vi.fn(),
  });
  let live: ReturnType<typeof createPushToTalk> = null;
  live = createPushToTalk({
    root,
    flags: ['sidekick'],
    lang: 'en-GB',
    onTranscript: (text) => live?.reply(`Heard: ${text}`),
  });
  voice = live;
  await checkSpeech();
  root.querySelector('input')?.click();

  key('keydown');
  const first = Recognition.current;
  key('keyup');
  first.result('stay');
  expect(status()).toContain('Read-aloud failed');
  first.onend?.();
  expect(status()).toContain('Read-aloud failed');
  expect(root.querySelector('output')?.textContent).toBe('Heard: stay');

  key('keydown');
  const second = Recognition.current;
  key('keyup');
  second.result('follow');
  second.onerror?.({ error: 'network' });
  expect(status()).toContain('Read-aloud failed');

  const asyncSpeak = vi.fn<(utterance: SpeechSynthesisUtterance) => void>();
  vi.stubGlobal('speechSynthesis', { speak: asyncSpeak, cancel: vi.fn() });
  key('keydown');
  const asyncHold = Recognition.current;
  key('keyup');
  asyncHold.result('blur-turn');
  asyncSpeak.mock.calls.at(-1)?.[0].dispatchEvent(new Event('error'));
  window.dispatchEvent(new Event('blur'));
  expect(status()).toContain('Read-aloud failed');

  vi.stubGlobal('speechSynthesis', { speak: vi.fn(), cancel: vi.fn() });
  key('keydown');
  expect(status()).toContain('Starting');
  const third = Recognition.current;
  key('keyup');
  third.result('clear');
  third.onend?.();
  expect(status()).toBe('Voice input sent.');
});

it('keeps captions as text and only speaks after opt-in', () => {
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', { speak, cancel });
  voice = mount();
  voice?.reply('<b>Stay</b>');
  expect(root.querySelector('output')?.textContent).toBe('<b>Stay</b>');
  expect(speak).not.toHaveBeenCalled();
  root.querySelector('input')?.click();
  voice?.reply('Ready');
  expect(speak).toHaveBeenCalledWith(expect.objectContaining({ lang: 'en-GB', text: 'Ready' }));
  root.querySelector('input')?.click();
  expect(cancel).toHaveBeenCalledOnce();
});
