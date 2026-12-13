// The bar over a note's text, in every view, about AI and this note: what it is working on since the
// Ask AI pop-up or the AI assistant was closed, what is ready to look at, and undo and redo for
// what it changed. Nothing shows when there is none of that.
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { Icon, useColors, type IconName } from '@/components/ui';
import { ENHANCE_OPTIONS } from '@/lib/ai';
import { forgetEdits, useEdits, type EditTarget } from '@/services/ai-edits';
import { clearNoteAiJob, type NoteAiJob } from '@/services/note-ai-jobs';

const MAX_NAME = 40;

/** What was asked for, in a few words: the student's own, or the choice they made. */
export function jobName(job: NoteAiJob): string {
  const name =
    job.kind === 'ask'
      ? job.request
      : job.task.kind === 'key_points'
        ? 'Key points'
        : job.task.kind === 'questions'
          ? 'Practice questions'
          : (job.task.mode === 'custom' && job.instructions) || labelOf(job.task.mode);
  const line = name.replace(/\s+/g, ' ').trim();
  return line.length > MAX_NAME ? `${line.slice(0, MAX_NAME - 1).trimEnd()}…` : line;
}

const labelOf = (mode: string) => ENHANCE_OPTIONS.find((o) => o.mode === mode)?.label ?? 'Improve';

function jobWords(job: NoteAiJob): { title: string; hint: string } {
  const name = `“${jobName(job)}”`;
  if (job.status === 'working') return { title: `Working on ${name}…`, hint: 'You can keep reading. It shows here when it’s ready.' };
  if (job.status === 'failed') return { title: `${name} didn’t work`, hint: 'Tap to see why and try again' };
  const hint =
    job.kind === 'write'
      ? 'Tap to check it and save it'
      : job.answer?.kind === 'rewrite'
        ? 'Tap to check the new version'
        : job.answer?.kind === 'flashcards'
          ? 'Tap to check the flashcards'
          : 'Tap to read the answer';
  return { title: `${name} is ready`, hint };
}

export function NoteAiBar({
  jobs,
  target,
  onOpenJob,
  onStep,
}: {
  /** AI's work on this note to show. */
  jobs: NoteAiJob[];
  /** The text on the screen, whose changes by AI can be undone: the note's, or a tab's. */
  target: EditTarget;
  onOpenJob: (job: NoteAiJob) => void;
  onStep: (way: 'undo' | 'redo') => void;
}) {
  const colors = useColors();
  const edits = useEdits(target);
  if (jobs.length === 0 && !edits) return null;
  return (
    <View className="border-b border-line bg-page" testID="note-ai-bar">
      <View className="w-full max-w-3xl gap-2 self-center px-4 py-2">
        {jobs.map((job) => (
          <JobRow key={job.id} job={job} onOpen={() => onOpenJob(job)} />
        ))}
        {edits ? (
          <View className="flex-row items-center gap-2">
            <Icon name="sparkles-outline" size={16} color={colors.primary} />
            <Text className="flex-1 text-sm font-semibold text-ink" numberOfLines={1}>
              Changed with AI
            </Text>
            <StepButton icon="arrow-undo-outline" label="Undo" disabled={!edits.canUndo} onPress={() => onStep('undo')} />
            <StepButton icon="arrow-redo-outline" label="Redo" disabled={!edits.canRedo} onPress={() => onStep('redo')} />
            <CloseButton label="Keep the note as it is and hide Undo and Redo" onPress={() => forgetEdits(target)} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

function JobRow({ job, onOpen }: { job: NoteAiJob; onOpen: () => void }) {
  const colors = useColors();
  const { title, hint } = jobWords(job);
  const failed = job.status === 'failed';
  return (
    <View
      className={`flex-row items-center rounded-2xl border pr-1 ${failed ? 'border-alert/40 bg-alert/10' : 'border-primary/30 bg-primary-soft'}`}
    >
      <Pressable
        onPress={onOpen}
        accessibilityRole="button"
        accessibilityLiveRegion="polite"
        className="flex-1 flex-row items-center gap-3 py-2.5 pl-3 pr-2 active:opacity-80"
      >
        {job.status === 'working' ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Icon name={failed ? 'alert-circle-outline' : 'sparkles'} size={20} color={failed ? colors.alert : colors.primary} />
        )}
        <View className="flex-1">
          <Text className="text-sm font-semibold text-ink" numberOfLines={2}>
            {title}
          </Text>
          <Text className="text-xs text-muted">{hint}</Text>
        </View>
      </Pressable>
      {job.status === 'working' ? null : (
        <CloseButton label={`Throw away “${jobName(job)}”`} onPress={() => clearNoteAiJob(job.id)} />
      )}
    </View>
  );
}

function StepButton({ icon, label, disabled, onPress }: { icon: IconName; label: string; disabled: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      className={`flex-row items-center gap-1.5 rounded-full border border-line bg-card px-3 py-1.5 active:bg-primary-soft ${disabled ? 'opacity-40' : ''}`}
    >
      <Icon name={icon} size={16} color={colors.primary} />
      <Text className="text-sm font-semibold text-primary">{label}</Text>
    </Pressable>
  );
}

function CloseButton({ label, onPress }: { label: string; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
      className="h-9 w-9 items-center justify-center rounded-full active:bg-surface"
    >
      <Icon name="close" size={18} color={colors.muted} />
    </Pressable>
  );
}
