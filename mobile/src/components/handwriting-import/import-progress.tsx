import { Text, View } from 'react-native';

import { AiErrorBox } from '@/components/ai/ai-parts';
import { ImportFrame, ImportSteps } from '@/components/handwriting-import/import-parts';
import { Button, Icon, useColors } from '@/components/ui';
import { currentStep, importProgress, isWorking } from '@/lib/handwriting-import';
import type { HandwritingImport } from '@/services/handwriting-import-api';

// A handwritten notes import being read on the server, or one that stopped (app/handwriting-import.tsx).

/** Why an import stopped, and what can be done about it. */
function stoppedMessage(job: HandwritingImport): string {
  if (job.status === 'cancelled') return 'You cancelled this import. Carry on to read the rest of its pages, or start again.';
  const reason = job.error || 'The import stopped.';
  if (job.errorCode === 'out_of_tokens') return `${reason} Pages already read are kept, so carrying on later doesn't pay for them again.`;
  if (job.errorCode === 'ai_unavailable') return `${reason} Pages already read are kept: try again in a few minutes.`;
  return reason;
}

export function ImportProgress({
  job,
  busy,
  error,
  onCancel,
  onRetry,
  onStartOver,
}: {
  job: HandwritingImport;
  /** A cancel, retry or start-over is under way. */
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onRetry: () => void;
  onStartOver: () => void;
}) {
  const colors = useColors();
  const working = isWorking(job);
  const step = currentStep(job);
  const reading = step === 'reading' && job.pageCount > 0 ? `Page ${Math.min(job.pagesDone + 1, job.pageCount)} of ${job.pageCount}` : undefined;
  const pages = job.pageCount === 1 ? '1 page' : `${job.pageCount} pages`;

  const footer = working ? (
    <Button label="Cancel import" icon="close" variant="secondary" disabled={busy} onPress={onCancel} />
  ) : (
    <>
      {job.errorCode !== 'unreadable' ? (
        <Button label={job.status === 'cancelled' ? 'Carry on' : 'Try again'} icon="refresh" variant="cta" disabled={busy} onPress={onRetry} />
      ) : null}
      <Button label="Start again with other pages" icon="images-outline" variant="secondary" disabled={busy} onPress={onStartOver} />
    </>
  );

  return (
    <ImportFrame footer={footer}>
      <View className="flex-row items-center gap-2 rounded-2xl bg-primary-soft px-3 py-2.5">
        <Icon name="document-text-outline" size={20} color={colors.primary} />
        <Text className="flex-1 text-sm text-ink" numberOfLines={1}>
          <Text className="font-semibold">{job.title || 'Your handwritten notes'}</Text>
          {` · ${pages}`}
        </Text>
      </View>
      {working ? (
        <>
          <ImportSteps mode={job.mode} step={step} progress={importProgress(job)} detail={reading} />
          <View className="flex-row items-start gap-3 rounded-2xl bg-calm-soft p-4">
            <Icon name="time-outline" size={22} color={colors.calm} />
            <Text className="flex-1 text-sm leading-5 text-ink">
              This takes about a minute for every few pages. You can leave this screen: the import carries on, and you can
              pick it up again from Create › Import handwritten notes.
            </Text>
          </View>
        </>
      ) : (
        <AiErrorBox message={stoppedMessage(job)} />
      )}
      {error ? <AiErrorBox message={error} /> : null}
    </ImportFrame>
  );
}
