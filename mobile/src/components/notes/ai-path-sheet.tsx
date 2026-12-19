// "Copy path for AI": copies where a note, one of its tabs, a section or a mark is (lib/note-path.ts),
// alone or in a request for an AI app connected to StudyMeAI (ChatGPT, Claude) to explain, improve
// or add to just that part. The AI app reads the part from the path (the server's get_note_part)
// and changes only it (edit_note_part).
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { Platform } from 'react-native';

import { ActionSheet } from '@/components/ui/action-sheet';
import { toast } from '@/lib/dialogs';
import { notePathLine, notePathText, pathRequestText, type NotePath, type NotePathNames, type PathRequest } from '@/lib/note-path';

/** The part a path is copied for, and the names its words line uses. */
export type AiPathTarget = { path: NotePath; names: NotePathNames };

export function AiPathSheet({ target, onClose }: { target: AiPathTarget | null; onClose: () => void }) {
  // The sheet closes itself when an action is picked.
  const copy = (request: PathRequest) => {
    if (!target) return;
    void Clipboard.setStringAsync(pathRequestText(request, notePathText(target.path, target.names)));
    toast('Copied. Paste it into ChatGPT or Claude');
  };
  const what = target?.path.section ? 'section' : target?.path.mark ? 'part' : target?.path.tabId ? 'tab' : 'note';
  return (
    <ActionSheet
      visible={target !== null}
      title="Copy path for AI"
      subtitle={target ? notePathLine(target.path, target.names).replace(/^StudyMeAI note: /, '') : undefined}
      wrapSubtitle
      onClose={onClose}
      actions={[
        { icon: 'link-outline', label: 'Copy path', tint: 'primary', onPress: () => copy('path') },
        { icon: 'book-outline', label: `Explain this ${what}`, heading: 'Copy a request for ChatGPT or Claude', onPress: () => copy('read') },
        { icon: 'create-outline', label: `Improve this ${what}`, onPress: () => copy('edit') },
        { icon: 'add-circle-outline', label: `Add more to this ${what}`, onPress: () => copy('add') },
        { icon: 'layers-outline', label: 'Make flashcards from it', onPress: () => copy('cards') },
        { icon: 'git-network-outline', label: 'Link my related notes', onPress: () => copy('links') },
        {
          icon: 'help-circle-outline',
          label: 'Connect ChatGPT or Claude',
          divider: true,
          // After this sheet has closed: a screen opening under it can fail on iOS.
          onPress: () => setTimeout(() => router.push('/connect-ai'), Platform.OS === 'ios' ? 350 : 0),
        },
      ]}
    />
  );
}
