import { decodeReaderData, DEFAULT_PREFS, encodeReaderData, type TextbookReaderData } from '@/components/textbook/types';

/**
 * What react-native-webview does on Android with a web view's first props: JSON put inside a
 * JavaScript template string, which the page then parses (RNCWebView.java, injectJavascriptObject).
 */
function throughAndroidWebView(value: unknown): unknown {
  const script = 'return `' + JSON.stringify(value) + '`;';
  return JSON.parse(new Function(script)() as string);
}

const data: TextbookReaderData = {
  chapter: {
    id: 'n-1',
    title: 'Chapter 1 "Forces"',
    body: '# Forces\n\nLine one\nA `code` span, ${not a variable}, a \\ backslash and $\\frac{a}{b}$.\n end',
    path: ['Year 12'],
    tags: [],
    createdBy: null,
  },
  images: {},
  extraImages: [],
  appTheme: 'dark',
  prefs: DEFAULT_PREFS,
  bookmarks: [],
  previous: null,
  next: { title: 'Chapter 2' },
};

describe('the textbook reader data on Android', () => {
  it('a note with line breaks does not survive the web view as plain props (why it is encoded)', () => {
    expect(() => throughAndroidWebView({ props: data })).toThrow();
  });

  it('arrives unchanged when encoded', () => {
    const arrived = throughAndroidWebView({ props: { data: encodeReaderData(data) } }) as { props: { data: string } };
    expect(decodeReaderData(arrived.props.data)).toEqual(data);
  });
});
