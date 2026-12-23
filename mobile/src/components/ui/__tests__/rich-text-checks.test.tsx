import { fireEvent, render, screen } from '@testing-library/react-native';

import { NoteChecksProvider } from '@/components/ui/note-checks';
import { RichText } from '@/components/ui/rich-text';

const TEXT = '- [ ] Revise chapter 3\n- [x] Read the summary';

describe('RichText checklists', () => {
  it('shows each item with its box, ticked or not, without the [ ] marks', async () => {
    await render(<RichText text={TEXT} />);

    expect(screen.getByText('Revise chapter 3')).toBeOnTheScreen();
    expect(screen.getByText('Read the summary')).toBeOnTheScreen();
    expect(screen.queryByText(/\[ \]|\[x\]/)).toBeNull();
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.map((b) => b.props.accessibilityState?.checked)).toEqual([false, true]);
    // Outside a note's own view the boxes can't be tapped.
    expect(screen.queryByTestId('check-box')).toBeNull();
  });

  it("ticks an item through the note's view when its box is tapped", async () => {
    const toggle = jest.fn();
    await render(
      <NoteChecksProvider toggle={toggle}>
        <RichText text={TEXT} />
      </NoteChecksProvider>,
    );

    fireEvent.press(screen.getByRole('checkbox', { name: 'Read the summary' }));
    expect(toggle).toHaveBeenCalledWith(1, TEXT);
  });
});
