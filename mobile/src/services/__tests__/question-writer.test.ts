import { AiRequestError, runAi } from '@/services/ai-api';
import { clearQuestionJob, getQuestionJob, startWritingQuestions } from '@/services/question-writer';

jest.mock('@/services/ai-api', () => {
  const actual = jest.requireActual('@/services/ai-api');
  return { ...actual, runAi: jest.fn() };
});

const request = { title: 'Averages', body: 'Mean, median, mode.', count: 5 };
const usage = { used: 1, limit: 60, left: 59, cost: 1 };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  clearQuestionJob('tab-1');
  clearQuestionJob('tab-2');
  jest.mocked(runAi).mockReset();
});

describe('writing more questions for a Q&A tab in the background', () => {
  it('keeps going with no screen open, and keeps what was asked for', async () => {
    jest.mocked(runAi).mockResolvedValue({ body: 'Q: Mode?\nA: Most often.', count: 1, usage } as never);
    const onUsage = jest.fn();
    startWritingQuestions('tab-1', request, { shownInstructions: 'Harder ones', onUsage });
    expect(getQuestionJob('tab-1')).toMatchObject({ status: 'writing', count: 5, instructions: 'Harder ones' });
    await flush();
    expect(getQuestionJob('tab-1')).toMatchObject({ status: 'ready', body: 'Q: Mode?\nA: Most often.' });
    expect(onUsage).toHaveBeenCalledWith(usage);
    expect(getQuestionJob('tab-2')).toBeNull();
  });

  it('says why when it fails, and asks afresh when tried again', async () => {
    jest.mocked(runAi).mockRejectedValueOnce(new AiRequestError('No AI credits left', 429, usage));
    startWritingQuestions('tab-1', request, { shownInstructions: '' });
    await flush();
    expect(getQuestionJob('tab-1')).toMatchObject({ status: 'failed', error: 'No AI credits left' });

    jest.mocked(runAi).mockResolvedValueOnce({ body: 'Q: A?\nA: B.', count: 1, usage } as never);
    startWritingQuestions('tab-1', request, { shownInstructions: '' });
    expect(jest.mocked(runAi).mock.calls[1][2]).toEqual({ fresh: true });
    await flush();
    expect(getQuestionJob('tab-1')?.status).toBe('ready');
  });

  it('drops an answer that arrives after the questions were thrown away', async () => {
    let answer: (value: unknown) => void = () => {};
    jest.mocked(runAi).mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    startWritingQuestions('tab-1', request, { shownInstructions: '' });
    clearQuestionJob('tab-1');
    answer({ body: 'Q: A?\nA: B.', count: 1, usage });
    await flush();
    expect(getQuestionJob('tab-1')).toBeNull();
  });
});
