import { imageSourceSite, noteArticleHtml, notesDocumentHtml, noteToText, type HtmlNote } from '@/lib/note-html';

const note = (change: Partial<HtmlNote> = {}): HtmlNote => ({
  title: 'Cells',
  style: 'plain',
  body: '',
  rows: [],
  summary: '',
  images: [],
  tabs: [],
  ...change,
});

describe('a note as a page', () => {
  it('escapes everything the note says, so nothing in it runs', () => {
    const html = noteArticleHtml(
      note({
        title: '<b>Cells</b>',
        body: 'Hi <script>alert(1)</script> & <img src=x onerror=alert(2)>',
        createdBy: '"Claude"',
        tags: ['<i>tag</i>'],
        path: ['<Biology>'],
        files: ['<a href=x>.pdf'],
        tabs: [{ kind: 'qa', title: '<u>Q</u>', questions: [{ question: '<script>q</script>', answer: '<img src=y>' }] }],
      }),
      { mode: 'web' },
    );
    expect(html).not.toMatch(/<script|<img src=x|<img src=y|<b>Cells|<i>tag|<a href=x|<u>Q/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('<h1 class="sm-title">&lt;b&gt;Cells&lt;/b&gt;</h1>');
    expect(html).toContain('Written by &quot;Claude&quot;');
  });

  it('formats headings, lists, maths, code and tables, without repeating the title', () => {
    const html = noteArticleHtml(
      note({ body: '# Cells\n## Parts\n**Nucleus** holds *DNA*.\n- one\n- two\n\n$$E = mc^2$$\n\n```\nx < 1\n```\n| a | b |\n| 1 | 2 |' }),
      { mode: 'web' },
    );
    expect(html).not.toContain('<h2>Cells</h2>');
    expect(html).toContain('<h3>Parts</h3>');
    expect(html).toContain('<strong>Nucleus</strong> holds <em>DNA</em>.');
    expect(html).toContain('<ul><li>one</li><li>two</li></ul>');
    expect(html).toMatch(/<div class="sm-math"><span class="katex"><math[^>]*display="block"/);
    expect(html).toContain('<pre class="sm-code"><code>x &lt; 1</code></pre>');
    expect(html).toContain('<table>');
  });

  it('puts pictures where the text names them, by attachment or file id, and the rest after', () => {
    const html = noteArticleHtml(
      note({
        body: 'Look:\n:::image file-1\nThat was it.',
        images: [
          { id: 'a1', fileId: 'file-1', src: 'data:image/png;base64,AAA', caption: 'A cell' },
          { id: 'a2', src: 'https://example.com/x.png', alt: 'Mitochondria' },
          { id: 'a3', src: '' },
        ],
      }),
      { mode: 'web' },
    );
    const placed = html.indexOf('data:image/png;base64,AAA');
    expect(placed).toBeGreaterThan(html.indexOf('Look:'));
    expect(placed).toBeLessThan(html.indexOf('That was it.'));
    expect(html).toContain('<figcaption>A cell</figcaption>');
    expect(html).toContain('<section class="sm-images"><h3>Image</h3>');
    expect(html).toContain('alt="Mitochondria"');
    expect(html.match(/<img /g)).toHaveLength(2); // one with nothing to load is left out
  });

  it('credits a picture with the site it came from, as a link, and leaves out a source that is not a web link', () => {
    const html = noteArticleHtml(
      note({
        images: [
          {
            id: 'a1',
            src: 'data:image/png;base64,AAA',
            caption: 'An ohmmeter',
            sourceUrl: 'https://www.Commons.wikimedia.org/wiki/File:Ohm.png?a=1&b="2"',
          },
          { id: 'a2', src: 'data:image/png;base64,BBB', sourceUrl: 'javascript:alert(1)' },
        ],
      }),
      { mode: 'web' },
    );
    expect(html).toContain(
      '<figcaption>An ohmmeter<br><span class="sm-source">Source: <a href="https://www.Commons.wikimedia.org/wiki/File:Ohm.png?a=1&amp;b=&quot;2&quot;" ' +
        'rel="noopener noreferrer nofollow">commons.wikimedia.org</a></span></figcaption>',
    );
    expect(html).not.toContain('javascript:');
  });

  it('reads the site from a source link', () => {
    expect(imageSourceSite('https://upload.wikimedia.org/a.png')).toBe('upload.wikimedia.org');
    expect(imageSourceSite('https://user@www.example.com:8080/x')).toBe('example.com');
    expect(imageSourceSite('ftp://example.com/x')).toBeNull();
    expect(imageSourceSite(null)).toBeNull();
  });

  it('folds answers on the web and writes them out in print', () => {
    const tabs: HtmlNote['tabs'] = [
      { kind: 'text', title: 'Key points', body: '- Cells are small' },
      { kind: 'qa', title: 'Questions & answers', questions: [{ question: '1. What holds DNA?', answer: 'The nucleus.' }] },
      {
        kind: 'quiz',
        title: 'Quiz',
        questions: [
          { type: 'mcq', question: 'Which is an organelle?', options: ['Ribosome', 'Atom'], answer: 0 },
          { type: 'true_false', question: 'Cells divide.', answer: true },
          { type: 'fill_blank', question: 'The ____ is the powerhouse.', answer: 'mitochondrion' },
          { type: 'short_answer', question: 'Why?', answer: 'Energy.', keyPoints: ['ATP'] },
        ],
      },
    ];
    const web = noteArticleHtml(note({ tabs }), { mode: 'web' });
    expect(web).toContain('<nav class="sm-contents" aria-label="Contents"><a href="#sm-note">Note</a><a href="#sm-tab-1">Key points</a>');
    expect(web).toContain('<details class="sm-answer"><summary>Show answer</summary><div><p>The nucleus.</p></div></details>');
    expect(web).toContain('<div class="sm-q"><p>What holds DNA?</p></div>'); // the list numbers it
    expect(web).toContain('<span class="sm-blank" aria-label="blank"></span>');
    expect(web).not.toContain('sm-answers');

    const print = noteArticleHtml(note({ tabs }), { mode: 'print' });
    expect(print).not.toContain('<details');
    expect(print).toContain('<div class="sm-answer"><p class="sm-answer-label">Answer</p><p>The nucleus.</p></div>');
    expect(print).toContain('<div class="sm-answers"><h3>Answers</h3><ol><li><p><strong>a) Ribosome</strong></p></li>');
    expect(print).toContain('<li><p><strong>True</strong></p></li>');
    expect(print).toContain('<ul><li>ATP</li></ul>');
    expect(print).toContain('<div class="sm-lines"></div>'); // room to write the answer
  });

  it('shows hints and solutions folded on the web only', () => {
    const body = ':::solution\nIt is 4.\n:::';
    expect(noteArticleHtml(note({ body }), { mode: 'web' })).toContain('<details class="sm-env sm-env-solution"><summary>Solution</summary>');
    expect(noteArticleHtml(note({ body }), { mode: 'print' })).toContain('<div class="sm-env sm-env-solution">');
  });

  it('shows Cornell notes as a table and handwritten notes as their pages', () => {
    const cornell = noteArticleHtml(note({ style: 'cornell', rows: [{ cue: 'Cell', notes: 'Smallest unit' }], summary: 'All life.' }), { mode: 'print' });
    expect(cornell).toContain('<th scope="row" class="sm-cue"><p>Cell</p></th><td><p>Smallest unit</p></td>');
    expect(cornell).toContain('<section class="sm-summary"><h3>Summary</h3><p>All life.</p></section>');

    const handwritten = noteArticleHtml(note({ style: 'handwritten', sheets: ['data:image/svg+xml;base64,AA', 'data:image/svg+xml;base64,BB'] }), {
      mode: 'print',
    });
    expect(handwritten).toContain('alt="Page 2 of the handwritten note"');
    expect(handwritten).toContain('<span class="sm-chip">Handwritten</span>');
  });

  it('makes one page from several notes, each with its own ids', () => {
    const html = notesDocumentHtml([note({ tabs: [{ kind: 'text', title: 'A', body: 'x' }] }), note({ title: 'Atoms' })], {
      mode: 'print',
      title: 'Biology',
    });
    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('<title>Biology</title>');
    expect(html).toContain('id="n1-tab-1"');
    expect(html).toContain('id="n2-note"');
    expect(html).toContain('@page { size: A4;');
    expect(html).not.toContain('<script');
  });
});

describe('a note as text', () => {
  it('has the note, then each tab, with a quiz’s answers at the end', () => {
    const text = noteToText(
      note({
        body: '# Cells\n**Cells** are $\\frac{1}{2}$ of it.',
        tabs: [
          { kind: 'qa', title: 'Q&A', questions: [{ question: 'Q1. Smallest unit?', answer: 'A cell.' }] },
          { kind: 'quiz', title: 'Quiz', questions: [{ type: 'mcq', question: 'Pick one', options: ['Yes', 'No'], answer: 1 }] },
        ],
      }),
    );
    expect(text.startsWith('Cells\n')).toBe(true);
    expect(text).toContain('Cells are');
    expect(text).not.toContain('**');
    expect(text).toContain('1. Smallest unit?\nAnswer: A cell.');
    expect(text).toContain('1. Pick one\n   a) Yes\n   b) No');
    expect(text).toContain('Answers:\n1. b) No');
  });
});
