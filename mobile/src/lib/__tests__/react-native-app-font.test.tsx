import { render, screen } from '@testing-library/react-native';

import { AppFontContext, Text, TextInput } from '@/lib/react-native-app-font';

function withFont(family: string | undefined, children: React.ReactNode) {
  return <AppFontContext.Provider value={family}>{children}</AppFontContext.Provider>;
}

describe('app font', () => {
  it('leaves text as it is when the phone font is chosen', async () => {
    await render(withFont(undefined, <Text>Hello</Text>));
    expect(screen.getByText('Hello')).not.toHaveStyle({ fontFamily: expect.anything() });
  });

  it('gives text and inputs the chosen font', async () => {
    await render(
      withFont(
        'Georgia',
        <>
          <Text>Hello</Text>
          <TextInput placeholder="Type" />
        </>,
      ),
    );
    expect(screen.getByText('Hello')).toHaveStyle({ fontFamily: 'Georgia' });
    expect(screen.getByPlaceholderText('Type')).toHaveStyle({ fontFamily: 'Georgia' });
  });

  it('keeps a font set on the text itself (icons, the reading font, code)', async () => {
    await render(
      withFont(
        'Georgia',
        <>
          <Text style={{ fontFamily: 'Ionicons' }}>icon</Text>
          <Text className="font-mono text-base">#ff0000</Text>
        </>,
      ),
    );
    expect(screen.getByText('icon')).toHaveStyle({ fontFamily: 'Ionicons' });
    expect(screen.getByText('#ff0000')).not.toHaveStyle({ fontFamily: 'Georgia' });
  });

  it('lets text inside other text take the outer font', async () => {
    await render(
      withFont(
        'Georgia',
        <Text style={{ fontFamily: 'serif' }}>
          Plants make <Text>sugar</Text>
        </Text>,
      ),
    );
    expect(screen.getByText('sugar')).not.toHaveStyle({ fontFamily: 'Georgia' });
  });
});
