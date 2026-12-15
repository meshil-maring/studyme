import type { QuizQuestion } from '@/lib/quiz';
import {
  blankOut,
  convertQuestion,
  emptyQuestion,
  finishQuestion,
  formatTabQuiz,
  isEmptyQuestion,
  parseAccepted,
  parseTabQuiz,
  questionProblem,
  shuffleChoices,
} from '@/lib/tab-quiz';

const blank = (question: string, answer: string, accept: string[] = []): QuizQuestion => ({
  id: 'b',
  type: 'fill_blank',
  question,
  answer,
  accept,
  explanation: '',
});
const choice = (options: string[], answer: number, question = 'Which organ pumps blood?'): QuizQuestion => ({
  id: 'c',
  type: 'mcq',
  question,
  options,
  answer,
  explanation: '',
});

describe("a Quiz tab's text", () => {
  it('reads back what it writes, switches and all', () => {
    const quiz = {
      questions: [blank('The heart pumps ____.', 'blood', ['Blood cells']), choice(['Heart', 'Lung'], 0)],
      inQuizzes: false,
      inMemories: true,
    };
    expect(parseTabQuiz(formatTabQuiz(quiz))).toEqual(quiz);
  });

  it('reads anything else as an empty quiz shown everywhere, and skips what is not a question', () => {
    expect(parseTabQuiz('- just text')).toEqual({ questions: [], inQuizzes: true, inMemories: true });
    const read = parseTabQuiz(
      JSON.stringify({ questions: [{ type: 'essay', question: 'x' }, { type: 'mcq', question: 'Q', options: [] }, { type: 'true_false', question: 'S', answer: false }] }),
    );
    expect(read.questions).toEqual([{ id: 'q3', type: 'true_false', question: 'S', answer: false, explanation: '' }]);
  });

  it('gives every question an id of its own, keeping the ones it has', () => {
    const read = parseTabQuiz(
      JSON.stringify({
        questions: [
          { id: 'a', type: 'true_false', question: 'One', answer: true },
          { id: 'a', type: 'true_false', question: 'Two', answer: true },
          { type: 'mcq', question: 'Three', options: ['x', 'y'], answer: 7 },
        ],
      }),
    );
    expect(read.questions.map((q) => q.id)).toEqual(['a', 'a-2', 'q3']);
    // A right answer that isn't one of the options falls back to the first.
    expect(read.questions[2]).toMatchObject({ answer: 0 });
  });

  it('reads questions an AI app wrote with LaTeX commands JSON read as escapes, mended', () => {
    const read = parseTabQuiz(String.raw`{"questions": [{"type": "mcq", "question": "Mean?", "options": ["$\bar{x}$", "$\frac{n}{2}$"], "answer": 0}]}`);
    expect(read.questions[0]).toMatchObject({ options: [String.raw`$\bar{x}$`, String.raw`$\frac{n}{2}$`] });
  });
});

describe('fill in the blank', () => {
  it('blanks the answer out of a sentence written in full, as whole words, whatever the case', () => {
    expect(blankOut('The Heart pumps blood.', 'heart')).toBe('The ____ pumps blood.');
    expect(blankOut('The heart pumps blood.', 'art')).toBe('The heart pumps blood.');
    expect(blankOut('Carbon  dioxide is breathed out.', 'carbon dioxide')).toBe('____ is breathed out.');
    expect(blankOut('It has a ____ already.', 'blank')).toBe('It has a ____ already.');
  });

  it('says what is missing, and is ready once the sentence has its one blank and an answer', () => {
    expect(questionProblem(blank('', 'x'))).toBe('Write the sentence.');
    expect(questionProblem(blank('No gap here.', 'blood'))).toBe('Put ____ where the missing words go.');
    expect(questionProblem(blank('A ____ and a ____.', 'x'))).toBe('Use one blank (____) in a question.');
    expect(questionProblem(blank('The heart pumps ____.', ' '))).toBe('Write the missing words as the answer.');
    expect(questionProblem(blank('The heart pumps blood.', 'blood'))).toBeNull();
    expect(questionProblem(blank('The heart pumps ___.', 'blood'))).toBeNull();
  });

  it('is saved with the blank in place and other answers without repeats', () => {
    expect(finishQuestion(blank(' The heart pumps blood. ', ' blood ', ['Blood', 'blood cells', ' ', 'Blood Cells']))).toMatchObject({
      question: 'The heart pumps ____.',
      answer: 'blood',
      accept: ['blood cells'],
    });
    expect(parseAccepted('mitochondrion, mitochondria ; ,')).toEqual(['mitochondrion', 'mitochondria']);
  });
});

describe('multiple choice', () => {
  it('needs a question, two options, a right one picked and no repeats', () => {
    expect(questionProblem(choice(['Heart', 'Lung'], 0, ' '))).toBe('Write the question.');
    expect(questionProblem(choice(['Heart', '', ''], 0))).toBe('Write at least two options.');
    expect(questionProblem(choice(['Heart', 'Lung', ''], 2))).toBe('Pick the right answer.');
    expect(questionProblem(choice(['Heart', 'heart!'], 0))).toBe('Two options say the same.');
    expect(questionProblem(choice(['Heart', 'Lung'], 1))).toBeNull();
  });

  it('is saved without its empty options, the right answer following', () => {
    expect(finishQuestion(choice(['', 'Lung ', '', 'Heart'], 3))).toMatchObject({ options: ['Lung', 'Heart'], answer: 1 });
  });

  it('can be shown in another order, keeping which option is right', () => {
    const order = [0.9, 0.1, 0.5];
    let i = 0;
    const shuffled = shuffleChoices(choice(['Heart', 'Lung', 'Liver', 'Brain'], 0), () => order[i++ % order.length]);
    expect(shuffled.type === 'mcq' && shuffled.options[shuffled.answer]).toBe('Heart');
    expect(shuffled.type === 'mcq' && [...shuffled.options].sort()).toEqual(['Brain', 'Heart', 'Liver', 'Lung']);
  });
});

describe('changing a question to another kind', () => {
  const sentence = blank('The heart pumps ____ around the body.', 'blood');

  it('keeps the blank as the right option, the sentence filled in as a true statement, or as a model answer', () => {
    expect(convertQuestion(sentence, 'mcq')).toMatchObject({ type: 'mcq', question: sentence.question, options: ['blood', '', '', ''], answer: 0 });
    expect(convertQuestion(sentence, 'true_false')).toMatchObject({ question: 'The heart pumps blood around the body.', answer: true });
    expect(convertQuestion(sentence, 'short_answer')).toMatchObject({ question: sentence.question, answer: 'blood', keyPoints: [] });
    expect(convertQuestion(choice(['Heart', 'Lung'], 1), 'fill_blank')).toMatchObject({ answer: 'Lung' });
    expect(convertQuestion({ id: 't', type: 'true_false', question: 'S', answer: false, explanation: 'why' }, 'mcq')).toMatchObject({
      options: ['True', 'False'],
      answer: 1,
      explanation: 'why',
    });
    expect(convertQuestion(sentence, 'fill_blank')).toBe(sentence);
  });

  it('knows a question with nothing in it', () => {
    expect(isEmptyQuestion(emptyQuestion('mcq', 'x'))).toBe(true);
    expect(isEmptyQuestion(emptyQuestion('true_false', 'x'))).toBe(true);
    expect(isEmptyQuestion(blank('', 'blood'))).toBe(false);
  });
});
