import { readAnkiCard, toText, type AnkiCard } from '@/lib/anki-cards';
import { parseRichText } from '@/lib/rich-text';

const rich = (html: string) => toText(html, true).text;
const plain = (html: string) => toText(html, false).text;

function card(question: string, answer: string, fields: Record<string, string>, more: Partial<AnkiCard> & { cloze?: boolean } = {}): AnkiCard {
  const { cloze = false, ...rest } = more;
  return {
    id: '1',
    type: { cloze, fields: Object.keys(fields), templates: [{ question, answer }] },
    ord: 0,
    fields: Object.values(fields),
    tags: '',
    deck: ['Deck'],
    ...rest,
  };
}

describe('templates', () => {
  const ANSWER = '{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}';

  it('leaves the repeated question out of the answer', () => {
    expect(readAnkiCard(card('{{Front}}', ANSWER, { Front: 'Q', Back: 'A' }))).toMatchObject({ front: 'Q', back: 'A' });
    expect(readAnkiCard(card('{{Front}}', '{{Front}}<hr id="answer">{{Back}}', { Front: 'Q', Back: 'A' }))).toMatchObject({ back: 'A' });
  });

  it('shows the parts for filled and empty fields', () => {
    const question = '{{Word}}{{#Hint}} ({{Hint}}){{/Hint}}{{^Hint}} (no hint){{/Hint}}';
    expect(readAnkiCard(card(question, '{{Back}}', { Word: 'chat', Hint: 'animal', Back: 'cat' }))?.front).toBe('chat (animal)');
    expect(readAnkiCard(card(question, '{{Back}}', { Word: 'chat', Hint: '<br>', Back: 'cat' }))?.front).toBe('chat (no hint)');
  });

  it("doesn't give the answer away with a box to type in or a hint", () => {
    const read = readAnkiCard(card('{{Front}} {{type:Back}} {{hint:Help}}', '{{Front}}<hr id=answer>{{type:Back}}', { Front: 'Q', Back: 'A', Help: 'H' }));
    expect(read).toMatchObject({ front: 'Q', back: 'A' });
  });

  it('names a side that is only a picture or a sound, and one with nothing', () => {
    expect(readAnkiCard(card('{{Front}}', ANSWER, { Front: '<img src="a%20b.jpg">', Back: '[sound:x.mp3]' }))).toEqual({
      front: 'See the picture',
      back: 'Listen',
      frontMedia: ['a b.jpg'],
      backMedia: ['x.mp3'],
    });
    expect(readAnkiCard(card('{{Front}}', ANSWER, { Front: 'Q', Back: '' }))?.back).toBe('(No answer)');
    expect(readAnkiCard(card('{{Front}}', ANSWER, { Front: '', Back: 'A' }))).toBeNull();
  });

  it('fills gaps, also inside each other and in formulas', () => {
    const cloze = (Text: string, ord = 0) => readAnkiCard(card('{{cloze:Text}}', '{{cloze:Text}}<br>{{Extra}}', { Text, Extra: '' }, { cloze: true, ord }));
    expect(cloze('{{c1::Paris is in {{c2::France}}}}', 1)).toMatchObject({ front: 'Paris is in [...]', back: 'Paris is in **France**' });
    expect(cloze('{{c1::Paris is in {{c2::France}}}}')).toMatchObject({ front: '[...]', back: '**Paris is in France**' });
    expect(cloze('Energy: \\(E={{c1::mc^2}}\\)')).toMatchObject({ front: 'Energy: $E=[...]$', back: 'Energy: $E=mc^2$' });
    expect(cloze('Only {{c2::two}}')).toBeNull();
    expect(cloze('{{c1::image-occlusion:rect:left=.1:top=.2}}')).toBeNull();
  });
});

describe('HTML as text', () => {
  it('keeps the lines apart as they were', () => {
    expect(rich('one<div>two</div><div>three</div>')).toBe('one\ntwo\nthree');
    expect(rich('one<br>two<br><br>three')).toBe('one\ntwo\n\nthree');
    expect(rich('one\n  two &lt;b&gt;&nbsp;&#233;')).toBe('one two <b> é');
  });

  it('puts formatting around the words of each line', () => {
    expect(rich('<b>one<br> two </b>three')).toBe('**one**\n**two** three');
    expect(rich('<u>a</u> <i>b</i> <s>c</s> <mark>d</mark> <code>e</code>')).toBe('__a__ *b* ~~c~~ ==d== `e`');
    expect(rich('<b><i>both</i></b>')).toBe('**both**');
    expect(plain('<b>bold</b> and <i>italic</i>')).toBe('bold and italic');
  });

  it('writes lists, one inside another too', () => {
    expect(rich('<ol><li>one<ul><li><b>a</b><li>b</ul></li><li><div>two</div></li></ol>after')).toBe('1. one\n  - **a**\n  - b\n2. two\nafter');
    expect(plain('<ul><li>x</li></ul>')).toBe('• x');
  });

  it('writes tables the app can show', () => {
    const text = rich('<table><tr><th>A</th><th>B</th></tr><tr><td>1<br>2</td><td>x|y</td></tr></table>');
    expect(text).toBe('| A | B |\n|---|---|\n| 1<br>2 | x\\|y |');
    const [table] = parseRichText(text);
    expect(table).toMatchObject({ type: 'table' });
    expect(table.rows).toHaveLength(1);
    expect(rich('<table><tr><td>only <b>one</b></td></tr></table>')).toBe('only **one**');
  });

  it('writes formulas and code in its own way', () => {
    expect(rich('a \\(x&lt;1\\)2 [$]y[/$] [latex]$z$[/latex] \\[a<br>b\\]')).toBe('a \\(x<1\\)2 $y$ $z$ $$a b$$');
    expect(rich('<pre>if x:<br>  y</pre>')).toBe('```\nif x:\n  y\n```');
    expect(rich('CO<sub>2</sub> 10<sup>-3</sup> x<sup>≥</sup>')).toBe('CO₂ 10⁻³ x≥');
  });

  it('leaves scripts, styles and web pictures out', () => {
    expect(toText('<style>.a{}</style>x<script>if (a<b) "</div>"</script><img src="https://a.b/c.png"><img src=d.png>', true)).toEqual({ text: 'x', media: ['d.png'] });
  });
});
