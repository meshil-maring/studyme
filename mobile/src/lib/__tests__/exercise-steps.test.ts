import { promptSteps, stepsAnswer, stepsStarted } from '@/lib/exercise-steps';

const CHECKLIST = `Complete this setup checklist on your own computer.
1. Install Python 3 from python.org.
   On Windows, check Add Python to PATH.
2. Open a terminal and run python --version.

3.
Start the REPL with python.
Submit your notes with the version number.`;

describe('promptSteps', () => {
  it('finds the numbered steps, with text over more lines or after the number', () => {
    expect(promptSteps(CHECKLIST)).toEqual({
      before: 'Complete this setup checklist on your own computer.',
      steps: ['Install Python 3 from python.org. On Windows, check Add Python to PATH.', 'Open a terminal and run python --version.', 'Start the REPL with python.'],
      after: 'Submit your notes with the version number.',
    });
  });

  it('is null without a list of two or more steps', () => {
    expect(promptSteps('Explain why it failed.')).toBeNull();
    expect(promptSteps('Explain:\n1. Why it failed.')).toBeNull();
  });
});

describe('stepsAnswer', () => {
  it('puts each step with its tick and note into one answer', () => {
    const entries = [
      { done: true, note: 'Python 3.12.1' },
      { done: false, note: '' },
    ];
    expect(stepsAnswer(['Check the version', 'Run the script'], entries, 'All fine')).toBe(
      '**Step 1: Check the version**\n✓ Done\nPython 3.12.1\n\n**Step 2: Run the script**\n○ Not done yet\n\n**Anything else**\nAll fine',
    );
    expect(stepsStarted(entries)).toBe(true);
    expect(stepsStarted([{ done: false, note: ' ' }])).toBe(false);
  });
});
