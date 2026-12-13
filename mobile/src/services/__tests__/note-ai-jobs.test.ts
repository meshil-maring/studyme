import { act, renderHook } from '@testing-library/react-native';

import { AiRequestError, runAi } from '@/services/ai-api';
import { clearNoteAiJob, getWriteJob, startAsking, startWriting, useNoteAiJobs } from '@/services/note-ai-jobs';

jest.mock('@/services/ai-api', () => {
  const actual = jest.requireActual('@/services/ai-api');
  return { ...actual, runAi: jest.fn() };
});

const usage = { used: 1, limit: 60, left: 59, cost: 1 };
const selection = { text: 'glucose', position: 0.5, section: null };
const ask = (request: string, noteId = 'n1', onUsage?: jest.Mock) =>
  startAsking({ noteId, tabId: null, selection, request, title: 'Plants', body: 'Plants make glucose.' }, onUsage);
const write = { noteId: 'n1', tabId: null, instructions: '', count: 10, request: { title: 'Plants', body: 'Plants make glucose.' } };

/** An AI answer to give later. */
function later() {
  let answer: (value: unknown) => void = () => {};
  jest.mocked(runAi).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)) as never);
  return (value: object) => act(async () => answer({ ...value, usage }));
}

afterEach(() => {
  jest.mocked(runAi).mockReset();
});

describe('AI working on a note in the background', () => {
  it('keeps several requests apart, each note with its own', async () => {
    const { result } = await renderHook(() => useNoteAiJobs('n1'));
    const onUsage = jest.fn();
    const first = later();
    const second = later();
    const other = later();
    const ids: number[] = [];
    await act(async () => {
      ids.push(ask('Simplify it', 'n1', onUsage), ask('Explain it'), ask('Expand it', 'n2'));
    });
    expect(result.current.map((j) => j.status)).toEqual(['working', 'working']);

    await second({ kind: 'answer', text: 'A sugar.', cached: true });
    expect(result.current).toMatchObject([
      { request: 'Simplify it', status: 'working', answer: null },
      { request: 'Explain it', status: 'ready' },
    ]);
    expect(result.current[1]).toHaveProperty('answer', { kind: 'answer', text: 'A sugar.' });
    expect(onUsage).not.toHaveBeenCalled();
    await first({ kind: 'rewrite', text: 'sugar' });
    expect(onUsage).toHaveBeenCalledWith(usage);

    await act(async () => ids.forEach(clearNoteAiJob));
    expect(result.current).toEqual([]);
    // Thrown away before its answer came: the answer is dropped.
    await other({ kind: 'answer', text: 'Late' });
    expect((await renderHook(() => useNoteAiJobs('n2'))).result.current).toEqual([]);
  });

  it('keeps why a request failed', async () => {
    jest.mocked(runAi).mockRejectedValueOnce(new AiRequestError('No AI credits left', 429, usage));
    const onUsage = jest.fn();
    const { result } = await renderHook(() => useNoteAiJobs('n1'));
    let id = 0;
    await act(async () => {
      id = ask('Simplify it', 'n1', onUsage);
    });
    expect(result.current).toMatchObject([{ status: 'failed', error: 'No AI credits left', answer: null }]);
    expect(onUsage).toHaveBeenCalledWith(usage);
    await act(async () => clearNoteAiJob(id));
  });

  it('writes one new version at a time: the last one asked for', async () => {
    const simplified = later();
    const expanded = later();
    startWriting({ ...write, task: { kind: 'enhance', mode: 'simplify' } });
    startWriting({ ...write, task: { kind: 'enhance', mode: 'expand' }, instructions: 'With examples' });
    await expanded({ body: 'Longer' });
    await simplified({ body: 'Shorter' });
    expect(getWriteJob('n1')).toMatchObject({
      status: 'ready',
      task: { kind: 'enhance', mode: 'expand' },
      instructions: 'With examples',
      source: 'Plants make glucose.',
      body: 'Longer',
    });
    clearNoteAiJob(getWriteJob('n1')!.id);
    expect(getWriteJob('n1')).toBeNull();
  });
});
