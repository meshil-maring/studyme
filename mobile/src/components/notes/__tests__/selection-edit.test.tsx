import { fireEvent, render, screen } from '@testing-library/react-native';

import { SelectionEditSheet } from '@/components/notes/selection-edit';
import type { Note } from '@/data/types';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const NOTE: Note = {
  id: 'n1',
  folderId: 'f1',
  title: 'Photosynthesis',
  style: 'plain',
  body: 'Plants make **glucose** using light.',
  rows: [],
  summary: '',
  createdBy: null,
  favoritedAt: null,
  studyMarks: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  deletedAt: null,
};
const selection = { text: 'glucose using light', position: 0.5, section: null };

describe('Edit selected text', () => {
  it('shows the words as written and saves the edit in their place', async () => {
    const onChange = jest.fn();
    const onClose = jest.fn();
    await render(<SelectionEditSheet note={NOTE} selection={selection} onChange={onChange} onClose={onClose} />);
    const input = screen.getByLabelText('Selected text');
    expect(input.props.value).toBe('**glucose** using light');
    await fireEvent.changeText(input, '**sugar** using sunlight');
    await fireEvent.press(screen.getByText('Save'));
    expect(onChange).toHaveBeenCalledWith({
      ...NOTE,
      body: 'Plants make **sugar** using sunlight.',
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('closes without saving when nothing changed', async () => {
    const onChange = jest.fn();
    const onClose = jest.fn();
    await render(<SelectionEditSheet note={NOTE} selection={selection} onChange={onChange} onClose={onClose} />);
    await fireEvent.press(screen.getByText('Save'));
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("says so when the words can't be found", async () => {
    await render(
      <SelectionEditSheet
        note={NOTE}
        selection={{ ...selection, text: 'zebra quantum orbit' }}
        onChange={jest.fn()}
        onClose={jest.fn()}
      />,
    );
    expect(screen.getByText(/Couldn't find the selected text/)).toBeTruthy();
  });
});
