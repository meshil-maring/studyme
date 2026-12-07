import { daysInWords, pathPrompt, timesInWords, type PathPromptInput } from '@/lib/path-prompt';

const BASE: PathPromptInput = {
  goal: 'Learn Python for data analysis',
  level: 'beginner',
  target: 'intermediate',
  days: [1, 2, 3, 4, 5],
  windows: [{ from: 18 * 60, to: 19 * 60 }],
  weeks: 0,
  language: 'English',
  timeZone: 'Asia/Kolkata',
};

const HOW =
  'Build it up from my level, with practice in every topic, a project at the end of each module and a milestone for each stage.\n' +
  'Show me the roadmap first and wait for my OK before you save it. When I say yes, save it, plan my study sessions on my StudyMe calendar, and give me the link to open it.';

describe('pathPrompt', () => {
  it('says the goal, level, time, time zone and language, then asks to see the roadmap before saving it', () => {
    expect(pathPrompt(BASE)).toBe(
      'Using StudyMeAI, plan a learning path for me in my StudyMe account.\n' +
        'Goal: Learn Python for data analysis.\n' +
        'Level: beginner now; I want to reach intermediate.\n' +
        'Study time: Monday to Friday, 18:00–19:00 (1 h a day). Length: suggest how long it should take.\n' +
        'My time zone is Asia/Kolkata. Teach me in English.\n' +
        HOW,
    );
  });

  it('adds the length, how the student learns, practice, notes to follow and anything else', () => {
    const prompt = pathPrompt({
      ...BASE,
      goal: 'Prepare for my university chemistry exam\n\nFocus on organic chemistry!',
      level: 'intermediate',
      target: 'advanced',
      days: [6, 0],
      windows: [
        { from: 19 * 60, to: 20 * 60 + 30 },
        { from: 7 * 60, to: 8 * 60 },
      ],
      weeks: 8,
      styles: ['Examples first', 'Lots of practice'],
      practiceShare: 0.65,
      language: ' Hindi ',
      notes: ['Chemistry syllabus', '  ', 'Unit 3 outline'],
      extra: 'My exam is on 15 March\nI like analogies,',
    });
    expect(prompt).toBe(
      'Using StudyMeAI, plan a learning path for me in my StudyMe account.\n' +
        'Goal: Prepare for my university chemistry exam. Focus on organic chemistry!\n' +
        'Level: intermediate now; I want to reach advanced.\n' +
        'Study time: Saturday and Sunday, 07:00–08:00 and 19:00–20:30 (2 h 30 min a day). Length: about 2 months (56 days).\n' +
        'My time zone is Asia/Kolkata. Teach me in Hindi.\n' +
        'How I like to learn: examples first and lots of practice. Practice: about 65% of each topic’s time (hands-on).\n' +
        'Read my StudyMe notes "Chemistry syllabus" and "Unit 3 outline" first, and follow them where they fit.\n' +
        'Also: My exam is on 15 March. I like analogies.\n' +
        HOW,
    );
  });

  it('leaves out what it does not know, and the usual amount of practice', () => {
    const prompt = pathPrompt({ ...BASE, timeZone: null, language: '', practiceShare: 0.5, styles: [], notes: [], extra: '  ' });
    expect(prompt).not.toMatch(/time zone|Teach me|Practice:|How I like|Read my|Also:/);
    expect(prompt.split('\n')).toHaveLength(6);
  });

  it('follows one note, and names an unusual length in weeks', () => {
    const prompt = pathPrompt({ ...BASE, weeks: 6, notes: ['Course outline'] });
    expect(prompt).toContain('Length: about 6 weeks (42 days).');
    expect(prompt).toContain('Read my StudyMe note "Course outline" first, and follow it where it fits.');
  });

  it('shows where the goal goes until there is one', () => {
    expect(pathPrompt({ ...BASE, goal: '   ' })).toContain('Goal: [what you want to learn]\n');
  });

  it('leaves out the study time with no days', () => {
    expect(pathPrompt({ ...BASE, days: [] })).toContain('\nLength: suggest how long it should take.\n');
  });
});

describe('daysInWords', () => {
  it('names the days Monday first, as a range when they follow each other', () => {
    expect(daysInWords([0, 1, 2, 3, 4, 5, 6])).toBe('every day');
    expect(daysInWords([1, 2, 3, 4, 5])).toBe('Monday to Friday');
    expect(daysInWords([4, 2, 3])).toBe('Tuesday to Thursday');
    expect(daysInWords([1, 3, 5])).toBe('Monday, Wednesday and Friday');
    expect(daysInWords([0, 1])).toBe('Monday and Sunday');
    expect(daysInWords([3])).toBe('Wednesday');
    expect(daysInWords([])).toBe('');
  });
});

describe('timesInWords', () => {
  it('lists the study times in order, in 24-hour time', () => {
    expect(timesInWords([{ from: 18 * 60, to: 19 * 60 }])).toBe('18:00–19:00');
    expect(
      timesInWords([
        { from: 20 * 60, to: 24 * 60 },
        { from: 6 * 60 + 30, to: 7 * 60 },
        { from: 12 * 60, to: 13 * 60 },
      ]),
    ).toBe('06:30–07:00, 12:00–13:00 and 20:00–24:00');
  });
});
