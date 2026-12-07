import {
  addHeard,
  aiActionLabel,
  aiResultLabel,
  appendSpoken,
  DEFAULT_VOICE_PREFS,
  defaultSpeechLanguage,
  fitStyle,
  heardText,
  insertSpoken,
  languageName,
  needsAi,
  NOT_HEARD,
  NOTHING_HEARD,
  problemMessage,
  readSpeechError,
  readVoicePrefs,
  sameLanguage,
  SPEECH_LANGUAGES,
  spokenPunctuation,
  stylesFor,
  WRITE_LANGUAGES,
  type Heard,
} from '@/lib/dictation';

/** What has been heard after these results from the recognizer: [transcript, isFinal]. */
function hear(results: [string, boolean][]): Heard {
  return results.reduce((heard, [text, isFinal]) => addHeard(heard, text, isFinal), NOTHING_HEARD);
}

describe('addHeard', () => {
  it('replaces the words still being heard, and keeps the finished ones', () => {
    expect(hear([['photo', false], ['photosynthesis', false]])).toEqual({ done: '', live: 'photosynthesis' });
    expect(hear([['photosynthesis makes', true], ['sugar', false]])).toEqual({ done: 'photosynthesis makes', live: 'sugar' });
  });

  it('puts each finished part after the one before (Android, iPhone)', () => {
    const heard = hear([
      ['plants make sugar', true],
      ['from', false],
      ['from light', true],
    ]);
    expect(heard).toEqual({ done: 'plants make sugar from light', live: '' });
    expect(heardText(hear([['plants make sugar', true], ['from', false]]))).toBe('plants make sugar from');
  });

  it('drops the finished words a browser repeats at the start of the next part', () => {
    const heard = hear([
      ['Plants make sugar', true],
      ['plants make sugar from', false],
      ['plants make sugar, from light', true],
    ]);
    expect(heard).toEqual({ done: 'Plants make sugar from light', live: '' });
  });

  it('keeps a new part that only starts like the last one', () => {
    expect(hear([['the cell', true], ['the nucleus', true]]).done).toBe('the cell the nucleus');
  });
});

describe('spokenPunctuation', () => {
  it('turns spoken punctuation into marks in English, with a capital after a full stop', () => {
    expect(spokenPunctuation('plants need light comma water and air full stop they make sugar', 'en-IN')).toBe(
      'plants need light, water and air. They make sugar',
    );
    expect(spokenPunctuation('what is osmosis question mark', 'en-US')).toBe('what is osmosis?');
    expect(spokenPunctuation('first point new paragraph second point new line third', 'en-GB')).toBe(
      'first point\n\nSecond point\nThird',
    );
  });

  it('leaves other words and other languages alone', () => {
    expect(spokenPunctuation('the period of a pendulum', 'en-US')).toBe('the period of a pendulum');
    expect(spokenPunctuation('the main point is the line of best fit', 'en-US')).toBe('the main point is the line of best fit');
    expect(spokenPunctuation('comma full stop', 'hi-IN')).toBe('comma full stop');
  });
});

describe('insertSpoken', () => {
  it('starts an empty box with a capital letter and puts the cursor after the words', () => {
    expect(insertSpoken('', null, 'newton laws of motion', 'line')).toEqual({
      text: 'Newton laws of motion',
      selection: { start: 21, end: 21 },
    });
  });

  it('adds to the end when there is no cursor, a space apart', () => {
    const edit = insertSpoken('Plants need light.', null, 'they make sugar', 'text');
    expect(edit.text).toBe('Plants need light. They make sugar');
    expect(edit.selection).toEqual({ start: 34, end: 34 });
    expect(appendSpoken('Plants need', 'light', 'text')).toBe('Plants need light');
  });

  it('goes where the cursor is, in place of selected text', () => {
    // After "Plants need ".
    expect(insertSpoken('Plants need water.', { start: 12, end: 12 }, 'light and', 'text')).toEqual({
      text: 'Plants need light and water.',
      selection: { start: 21, end: 21 },
    });
    // "cell" selected.
    expect(insertSpoken('The cell wall', { start: 4, end: 8 }, 'plant', 'text').text).toBe('The plant wall');
  });

  it('keeps a one-line box on one line', () => {
    expect(insertSpoken('', null, 'first\nsecond', 'line').text).toBe('First second');
  });

  it('puts several lines in as paragraphs of their own', () => {
    expect(insertSpoken('Intro', null, '- one\n- two', 'note').text).toBe('Intro\n\n- one\n- two');
    expect(insertSpoken('End', { start: 0, end: 0 }, 'one\ntwo', 'note').text).toBe('One\ntwo\n\nEnd');
  });

  it('starts a heading or bullet with a capital', () => {
    expect(insertSpoken('## ', null, 'photosynthesis', 'note').text).toBe('## Photosynthesis');
    expect(insertSpoken('- ', null, 'light', 'note').text).toBe('- Light');
  });

  it('changes nothing when nothing was said', () => {
    expect(insertSpoken('abc', { start: 1, end: 2 }, '  ', 'text')).toEqual({ text: 'abc', selection: { start: 2, end: 2 } });
  });
});

describe('languages', () => {
  it('starts in the language of the phone, or the nearest one', () => {
    expect(defaultSpeechLanguage('en-IN')).toBe('en-IN');
    expect(defaultSpeechLanguage('en_GB')).toBe('en-GB');
    expect(defaultSpeechLanguage('hi')).toBe('hi-IN');
    expect(defaultSpeechLanguage('fr-CA')).toBe('fr-FR');
    expect(defaultSpeechLanguage('xx-YY')).toBe('en-US');
    expect(defaultSpeechLanguage(undefined)).toBe('en-US');
  });

  it('names a language, and knows when writing in one is just the one spoken', () => {
    expect(languageName('hi-IN')).toBe('Hindi');
    expect(languageName('xx-YY')).toBe('xx-YY');
    expect(sameLanguage('en-IN', 'English')).toBe(true);
    expect(sameLanguage('pt-BR', 'Portuguese')).toBe(true);
    expect(sameLanguage('hi-IN', 'Hindi')).toBe(true);
    expect(sameLanguage('hi-IN', 'English')).toBe(false);
  });

  it('lists each language to write in once', () => {
    expect(new Set(WRITE_LANGUAGES).size).toBe(WRITE_LANGUAGES.length);
    expect(WRITE_LANGUAGES[0]).toBe('English');
    expect(WRITE_LANGUAGES).toEqual(expect.arrayContaining(['Hindi', 'Portuguese', 'Spanish', 'Chinese (simplified)']));
    expect(WRITE_LANGUAGES).not.toContain('English (UK)');
    expect(new Set(SPEECH_LANGUAGES.map((l) => l.tag)).size).toBe(SPEECH_LANGUAGES.length);
  });
});

describe('StudyMe AI choices', () => {
  it('offers study notes only in a note', () => {
    expect(stylesFor('line').map((s) => s.style)).toEqual(['words', 'tidy']);
    expect(stylesFor('note').map((s) => s.style)).toEqual(['words', 'tidy', 'notes']);
    expect(fitStyle('notes', 'text')).toBe('tidy');
    expect(fitStyle('notes', 'note')).toBe('notes');
  });

  it('asks StudyMe AI only when there is something to do, and says what', () => {
    expect(needsAi('words', null)).toBe(false);
    expect(needsAi('words', 'English')).toBe(true);
    expect(needsAi('tidy', null)).toBe(true);
    expect(aiActionLabel('notes', null)).toBe('Make notes');
    expect(aiActionLabel('notes', 'English')).toBe('Make notes in English');
    expect(aiActionLabel('tidy', null)).toBe('Tidy up');
    expect(aiActionLabel('words', 'Hindi')).toBe('Translate into Hindi');
    expect(aiResultLabel('words', 'Hindi')).toBe('Translated into Hindi');
    expect(aiResultLabel('notes', 'English')).toBe('Made into study notes, in English');
    expect(aiResultLabel('tidy', null)).toBe('Tidied up');
  });

  it('reads saved choices, dropping any no longer offered', () => {
    expect(readVoicePrefs(null)).toEqual(DEFAULT_VOICE_PREFS);
    expect(readVoicePrefs('not json')).toEqual(DEFAULT_VOICE_PREFS);
    expect(readVoicePrefs(JSON.stringify({ lang: 'hi-IN', style: 'notes', to: 'English' }))).toEqual({
      lang: 'hi-IN',
      style: 'notes',
      to: 'English',
    });
    expect(readVoicePrefs(JSON.stringify({ lang: 'xx', style: 'shout', to: 'Klingon' }))).toEqual(DEFAULT_VOICE_PREFS);
  });
});

describe('when it does not work', () => {
  it('reads the recognizer’s errors', () => {
    expect(readSpeechError('aborted')).toBeNull();
    expect(readSpeechError('no-speech')).toEqual({ hint: NOT_HEARD });
    expect(readSpeechError('not-allowed')).toEqual({ problem: 'denied' });
    expect(readSpeechError('language-not-supported')).toEqual({ problem: 'language' });
    expect(readSpeechError('network')).toEqual({ problem: 'network' });
    expect(readSpeechError('something-new')).toEqual({ problem: 'failed' });
  });

  it('says what to do on a phone or in a browser', () => {
    expect(problemMessage('language', { web: false, language: 'Hindi' })).toBe(
      'Voice typing can’t hear Hindi on this phone yet. Pick another language.',
    );
    expect(problemMessage('denied', { web: true, language: 'Hindi' })).toContain('address bar');
    expect(problemMessage('update', { web: false, language: 'Hindi' })).toContain('Update the app');
  });
});
