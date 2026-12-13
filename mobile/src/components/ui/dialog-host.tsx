// Draws the app's pop-ups (lib/dialogs.ts): questions, messages and short notices, in the app's
// colours and the same on phones and the web. Lives once, in the root layout, over every screen.
import { useEffect, useRef, type ReactNode } from 'react';
import { Keyboard, Modal, Platform, Pressable, ScrollView, Text, View, type ViewInstance } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FullWindowOverlay } from 'react-native-screens';

import { Icon, scaled, useColors, type Colors, type IconName } from '@/components/ui';
import { answerDialog, closeToast, useDialog, useToast, type Dialog, type Toast } from '@/lib/dialogs';

export function DialogHost() {
  const dialog = useDialog();
  const toast = useToast();
  return (
    <>
      {toast ? <ToastPill key={toast.id} toast={toast} /> : null}
      {/* Mounted only while open, and anew for each: on the web the last one mounted is on top. */}
      {dialog ? (
        <Over key={dialog.id} onBack={() => answerDialog(dialog.id, false)}>
          <DialogCard dialog={dialog} />
        </Over>
      ) : null}
    </>
  );
}

/**
 * Over everything, other pop-ups too (the image viewer, a form). An iPhone shows only one Modal at a
 * time from here, so there it goes straight on the window instead.
 */
function Over({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  if (Platform.OS === 'ios') return <FullWindowOverlay>{children}</FullWindowOverlay>;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onBack} statusBarTranslucent navigationBarTranslucent>
      {children}
    </Modal>
  );
}

function iconOf({ kind, okLabel }: Dialog): IconName {
  if (kind === 'question') return 'help-circle-outline';
  if (kind === 'done') return 'checkmark-circle-outline';
  return kind === 'danger' && /^(delete|empty|clear|remove|discard)/i.test(okLabel) ? 'trash-outline' : 'alert-circle-outline';
}

const accentOf = (kind: Dialog['kind'], colors: Colors) =>
  ({ danger: colors.alert, question: colors.primary, problem: colors.warning, done: colors.calm })[kind];

/** Longer button labels than this ("Use the lighter version") get a line each. */
const MAX_SIDE_BY_SIDE = 16;

function DialogCard({ dialog }: { dialog: Dialog }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  const { id, kind, title, message, okLabel, cancelLabel } = dialog;
  const accent = accentOf(kind, colors);
  const stacked = okLabel.length > MAX_SIDE_BY_SIDE;

  const shown = useSharedValue(still ? 1 : 0);
  useEffect(() => {
    shown.set(withTiming(1, { duration: still ? 0 : 160 }));
  }, [still, shown]);
  const backStyle = useAnimatedStyle(() => ({ opacity: shown.get() }));
  const cardStyle = useAnimatedStyle(() => ({ opacity: shown.get(), transform: [{ scale: 0.94 + shown.get() * 0.06 }] }));

  // The keyboard would cover it on a phone. In a browser, Enter answers with the button that loses
  // nothing, and Tab goes to the other one.
  const first = useRef<ViewInstance>(null);
  useEffect(() => {
    if (Platform.OS !== 'web') {
      Keyboard.dismiss();
      return;
    }
    // Not at once: a pop-up underneath still holds the focus until this one has opened.
    const timer = setTimeout(() => first.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, []);

  const cancel = cancelLabel ? (
    <DialogButton
      key="cancel"
      ref={kind === 'danger' ? first : undefined}
      label={cancelLabel}
      look="border-line bg-card active:bg-surface"
      text="text-ink"
      grow={!stacked}
      onPress={() => answerDialog(id, false)}
    />
  ) : null;
  const ok = (
    <DialogButton
      key="ok"
      ref={kind === 'danger' ? undefined : first}
      label={okLabel}
      look={kind === 'danger' ? 'border-alert bg-alert active:opacity-80' : 'border-primary bg-primary active:bg-primary-dark'}
      text="text-white"
      grow={!stacked}
      onPress={() => answerDialog(id, true)}
    />
  );

  return (
    <View
      className="flex-1 items-center justify-center px-6"
      style={{ paddingTop: insets.top + scaled(16), paddingBottom: insets.bottom + scaled(16) }}
    >
      <Animated.View style={backStyle} className="absolute inset-0 bg-black/50" />
      {/* A tap outside is a "no". Screen readers and the Tab key have the buttons for that. */}
      <Pressable className="absolute inset-0" onPress={() => answerDialog(id, false)} accessible={false} tabIndex={-1} testID="dialog-outside" />
      <Animated.View
        style={[{ maxWidth: scaled(400) }, cardStyle]}
        className="w-full shrink rounded-3xl border border-line bg-card p-6 shadow-xl"
        role="alertdialog"
        aria-label={title}
        accessibilityViewIsModal
        testID="dialog"
      >
        <View
          className="mb-4 items-center justify-center self-center rounded-full"
          style={{ width: scaled(60), height: scaled(60), backgroundColor: `${accent}22` }}
        >
          <Icon name={iconOf(dialog)} size={30} color={accent} />
        </View>
        <Text className="text-center text-lg font-bold text-ink" accessibilityRole="header" numberOfLines={4}>
          {title}
        </Text>
        {message ? (
          <ScrollView className="mt-2 shrink grow-0" contentContainerClassName="pb-1" alwaysBounceVertical={false}>
            <Text className="text-center text-base leading-6 text-muted">{message}</Text>
          </ScrollView>
        ) : null}
        <View className={`mt-5 gap-3 ${stacked ? '' : 'flex-row'}`}>{stacked ? [ok, cancel] : [cancel, ok]}</View>
      </Animated.View>
    </View>
  );
}

function DialogButton({
  ref,
  label,
  look,
  text,
  grow,
  onPress,
}: {
  ref?: React.Ref<ViewInstance>;
  label: string;
  look: string;
  text: string;
  /** Beside the other button, sharing the width. */
  grow: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      accessibilityRole="button"
      className={`items-center justify-center rounded-2xl border px-3 py-3.5 ${grow ? 'flex-1' : ''} ${look}`}
    >
      <Text className={`text-center text-base font-semibold ${text}`}>{label}</Text>
    </Pressable>
  );
}

/** Time to read it: longer for more words. */
const toastMs = (message: string) => Math.min(6000, 2000 + message.length * 45);

function ToastPill({ toast }: { toast: Toast }) {
  const insets = useSafeAreaInsets();
  const still = useReducedMotion();
  const shown = useSharedValue(still ? 1 : 0);
  useEffect(() => {
    shown.set(withTiming(1, { duration: still ? 0 : 160 }));
    const timer = setTimeout(() => closeToast(toast.id), toastMs(toast.message));
    return () => clearTimeout(timer);
  }, [toast, still, shown]);
  const style = useAnimatedStyle(() => ({ opacity: shown.get(), transform: [{ translateY: (1 - shown.get()) * 12 }] }));
  return (
    <View
      pointerEvents="none"
      className="absolute left-0 right-0 items-center px-6"
      style={{ bottom: insets.bottom + scaled(88), zIndex: 60, elevation: 14 }}
    >
      <Animated.View
        style={[{ maxWidth: scaled(440) }, style]}
        className="rounded-2xl bg-ink px-5 py-3 shadow-lg"
        role="status"
        accessibilityLiveRegion="polite"
        testID="toast"
      >
        <Text className="text-center text-base font-semibold text-page">{toast.message}</Text>
      </Animated.View>
    </View>
  );
}
