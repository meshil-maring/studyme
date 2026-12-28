import { readAnkiCard } from '@/lib/anki-cards';
import { AnkiFileError, placeDecks, readAnkiPackage } from '@/lib/anki-package';
import { ankiFile, openWithNode } from '@/test-utils/anki';

describe.each(['new', 'legacy'] as const)('a file exported by Anki (%s format)', (format) => {
  it('gives its decks and what their cards say', async () => {
    const file = await readAnkiPackage(ankiFile(format), openWithNode);
    const read = file.decks.map((deck) => [deck.path.join('::'), deck.cards.map((card) => readAnkiCard(card))] as const);

    const text = (front: string, back: string) => ({ front, back, frontMedia: [], backMedia: [] });
    expect(read).toEqual([
      [
        'Biology',
        [
          text('What is DNA?', 'The **molecule** of heredity & more\n- double helix\n- 4 *bases*'),
          text('The [...] makes ATP.', 'The **mitochondria** makes ATP.\nPowerhouse'),
          text('The mitochondria makes [which molecule].', 'The mitochondria makes **ATP**.\nPowerhouse'),
        ],
      ],
      [
        'Biology::Cells',
        [
          text('Nucleus', 'Holds the DNA'),
          text('Holds the DNA', 'Nucleus'),
          { front: 'Name this', back: 'A cell', frontMedia: ['cell été.png'], backMedia: ['hello.wav'] },
        ],
      ],
      ['Maths', [text('Solve $x^2=4$', '$$x=\\pm 2$$'), text('Water?', 'H₂O')]],
    ]);
  });

  it('gives its pictures and sounds by name', async () => {
    const file = await readAnkiPackage(ankiFile(format), openWithNode);
    expect([...file.media('cell été.png')!.slice(1, 4)]).toEqual([...Buffer.from('PNG')]);
    expect(Buffer.from(file.media('hello.wav')!.slice(0, 4)).toString()).toBe('RIFF');
    expect(file.media('hello.wav')).toHaveLength(444);
    expect(file.media('other.png')).toBeNull();
  });
});

describe('files that cannot be read', () => {
  it('says so for another kind of file, and for one cut short', async () => {
    await expect(readAnkiPackage(new Uint8Array(100), openWithNode)).rejects.toThrow('isn’t an AnkiDroid file');
    const whole = ankiFile('new');
    await expect(readAnkiPackage(whole.slice(0, whole.length / 2), openWithNode)).rejects.toThrow('damaged');
    await expect(readAnkiPackage(whole, () => Promise.reject(new Error('no such table')))).rejects.toBeInstanceOf(AnkiFileError);
  });
});

describe('placeDecks', () => {
  const place = (...names: string[]) => Object.fromEntries([...placeDecks(names.map((name) => ({ id: name, path: name.split('::') })))]);

  it('makes a deck of each top deck and groups of the decks inside it', () => {
    expect(place('Biology', 'Biology::Cells', 'Biology::Cells::Parts', 'Maths')).toEqual({
      Biology: { deck: 'Biology', group: null },
      'Biology::Cells': { deck: 'Biology', group: 'Cells' },
      'Biology::Cells::Parts': { deck: 'Biology', group: 'Cells › Parts' },
      Maths: { deck: 'Maths', group: null },
    });
  });

  it('leaves out the decks around one exported on its own', () => {
    expect(place('School::Biology', 'School::Biology::Cells')).toEqual({
      'School::Biology': { deck: 'Biology', group: null },
      'School::Biology::Cells': { deck: 'Biology', group: 'Cells' },
    });
    expect(place('School::Biology::Cells')).toEqual({ 'School::Biology::Cells': { deck: 'Cells', group: null } });
  });
});
