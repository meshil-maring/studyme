import { NotesPage } from '@/components/notes/notes-page';
import { HeaderHomeButton } from '@/components/ui/header-home-button';
import { ScreenTip } from '@/components/ui/screen-tip';

/**
 * The Notes tab: top-level folders and notes, and search and filters across every note.
 * It fills the screen (no bottom bar, see components/ui/tab-bar.tsx), with a back button to Home.
 */
export default function NotesScreen() {
  return (
    <NotesPage
      back={<HeaderHomeButton />}
      header={<ScreenTip id="notes" />}
      emptyText="Make a folder for each class, like Class 10. Inside it, add folders for subjects, then chapters, then topics."
    />
  );
}
