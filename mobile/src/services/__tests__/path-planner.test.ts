import type { PlanRequest } from '@/lib/path-plan';
import { DEFAULT_AVAILABILITY } from '@/lib/paths';
import { AiRequestError, runAi } from '@/services/ai-api';
import { clearPlanJob, getPlanJob, startPlanning, type PlanDraft } from '@/services/path-planner';

jest.mock('@/services/ai-api', () => {
  const actual = jest.requireActual('@/services/ai-api');
  return { ...actual, runAi: jest.fn() };
});

const draft: PlanDraft = {
  goal: 'Learn Python',
  subject: '',
  level: 'beginner',
  target: 'intermediate',
  availability: DEFAULT_AVAILABILITY,
  weeks: 0,
  styleTags: [],
  styleExtra: '',
  practiceShare: 0.5,
  notify: true,
  allowSkip: true,
  sources: [],
  changes: '',
};
const request = { goal: 'Learn Python' } as PlanRequest;
const usage = { used: 8, limit: 60, left: 52, cost: 8 };
const plan = { title: 'Python', summary: '', stages: [], fixes: { droppedPrereqs: 0, reordered: 0 } };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => clearPlanJob());

describe('planning a roadmap in the background', () => {
  it('keeps going with no screen open, and keeps the result and the draft', async () => {
    jest.mocked(runAi).mockResolvedValue({ plan, usage } as never);
    const onUsage = jest.fn();
    startPlanning(draft, request, { fresh: false, onUsage });
    expect(getPlanJob()).toMatchObject({ status: 'planning', label: 'Planning your roadmap…' });
    await flush();
    expect(getPlanJob()).toMatchObject({ status: 'ready', plan, draft: { goal: 'Learn Python' } });
    expect(onUsage).toHaveBeenCalledWith(usage);
  });

  it('keeps the last roadmap when planning again fails', async () => {
    jest.mocked(runAi).mockResolvedValueOnce({ plan, usage } as never).mockRejectedValueOnce(new AiRequestError('No AI credits left', 429, usage));
    startPlanning(draft, request, { fresh: false });
    await flush();
    startPlanning(draft, request, { fresh: true });
    expect(getPlanJob()).toMatchObject({ status: 'planning', label: 'Planning it again…' });
    await flush();
    expect(getPlanJob()).toMatchObject({ status: 'failed', error: 'No AI credits left', plan });
  });

  it('drops an answer that comes after the plan was cancelled', async () => {
    let answer: (value: unknown) => void = () => undefined;
    jest.mocked(runAi).mockReturnValue(new Promise((resolve) => (answer = resolve)) as never);
    startPlanning(draft, request, { fresh: false });
    clearPlanJob();
    answer({ plan, usage });
    await flush();
    expect(getPlanJob()).toBeNull();
  });
});
