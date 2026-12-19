// A mark's menu (lib/marks.ts): rename it, copy its path for an AI app, or take it off. Opened from
// the list of marks or from a mark's bookmark in the text, in the textbook reader and in the
// standard view.
import { useState } from 'react';

import { ActionSheet } from '@/components/ui/action-sheet';
import { FormModal } from '@/components/ui/form-modal';
import type { Note } from '@/data/types';
import { toast } from '@/lib/dialogs';
import { removeMark, renameMark } from '@/lib/marks';

/** A mark, by its number in the note (as lib/marks.ts noteMarks counts them) and its name. */
export type MarkRef = { index: number; label: string };

export function MarkMenu({
  note,
  mark,
  onClose,
  onChange,
  onCopyPath,
}: {
  /** The note the mark is in, as the view shows it (a tab as a note of its own). */
  note: Note;
  mark: MarkRef | null;
  onClose: () => void;
  /** The note with the mark renamed or removed, to save. */
  onChange: (next: Note) => void;
  /** "Copy path for AI": where the mark is, for an AI app to read or change that part (lib/note-path.ts). */
  onCopyPath?: (mark: MarkRef) => void;
}) {
  const [renaming, setRenaming] = useState<MarkRef | null>(null);
  const change = (next: Note | null) => {
    if (next) onChange(next);
    else toast("That mark can't be found in the note any more");
  };
  return (
    <>
      <ActionSheet
        visible={mark !== null}
        title={mark?.label ?? ''}
        subtitle="Mark"
        actions={
          mark
            ? [
                {
                  icon: 'pencil-outline',
                  label: 'Rename',
                  onPress: () => {
                    onClose();
                    setRenaming(mark);
                  },
                },
                ...(onCopyPath
                  ? [
                      {
                        icon: 'link-outline' as const,
                        label: 'Copy path for AI',
                        onPress: () => {
                          onClose();
                          onCopyPath(mark);
                        },
                      },
                    ]
                  : []),
                {
                  icon: 'bookmark-outline',
                  label: 'Remove mark',
                  tone: 'danger',
                  onPress: () => {
                    onClose();
                    change(removeMark(note, mark.index));
                  },
                },
              ]
            : []
        }
        onClose={onClose}
      />
      <FormModal
        visible={renaming !== null}
        title="Rename mark"
        fields={[{ key: 'name', label: 'Name', placeholder: 'Left empty, it is named after its words' }]}
        initialValues={{ name: renaming?.label ?? '' }}
        saveLabel="Rename"
        onCancel={() => setRenaming(null)}
        onSave={(values) => {
          const picked = renaming;
          setRenaming(null);
          if (picked) change(renameMark(note, picked.index, values.name ?? ''));
        }}
      />
    </>
  );
}
