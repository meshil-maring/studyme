import { openDialog } from '@/lib/dialogs';

/**
 * Asks a yes/no question in the app's own pop-up (lib/dialogs.ts). The yes button is red
 * (`destructive`) unless `style` is 'default', for a question that loses nothing.
 */
export function confirm(title: string, message: string, confirmLabel = 'Delete', style: 'destructive' | 'default' = 'destructive'): Promise<boolean> {
  return openDialog({
    kind: style === 'destructive' ? 'danger' : 'question',
    title,
    message,
    okLabel: confirmLabel,
    cancelLabel: 'Cancel',
  });
}
