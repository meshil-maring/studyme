import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
  type ScrollViewInstance,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AiUsageLine, useUpdateAiUsage } from '@/components/ai/ai-usage';
import { Button, Icon, IconButton, type IconName, scaled, useColors } from '@/components/ui';
import { Chips } from '@/components/ui/chips';
import { RichText } from '@/components/ui/rich-text';
import { getVoicePrefs, setVoicePrefs } from '@/data/settings';
import { useDictation } from '@/hooks/use-dictation';
import {
  aiActionLabel,
  aiResultLabel,
  DEFAULT_VOICE_PREFS,
  defaultSpeechLanguage,
  fitStyle,
  heardText,
  languageName,
  needsAi,
  problemMessage,
  sameLanguage,
  SPEECH_LANGUAGES,
  spokenPunctuation,
  stylesFor,
  WRITE_LANGUAGES,
  type VoiceField,
  type VoicePrefs,
} from '@/lib/dictation';
import { useOptionalAccount } from '@/providers/account-context';
import { AiRequestError, runAi, useAiStatus } from '@/services/ai-api';
import { deviceLanguage, speechSupport } from '@/services/speech';

// Voice typing: a microphone beside a text box opens a sheet that listens, shows the words as they
// come, and adds them to the box. Signed in, StudyMe AI can first tidy them up, make study notes of
// them or write them in another language (the server's voice_text). How the words go in is
// lib/dictation.ts; the recognizer is hooks/use-dictation.ts.

/** Whether voice typing can be offered here: not in a browser that can't hear (an old phone app says to update). */
export function canOfferVoice(): boolean {
  return speechSupport() !== 'browser';
}

/** The microphone beside a text box: say what to write instead of typing it. */
export function VoiceButton({
  label,
  field = 'text',
  onText,
  small = false,
}: {
  /** The box's name, for screen readers and the sheet: "Title", "Your question". */
  label: string;
  field?: VoiceField;
  /** Gets the words to add to the box. */
  onText: (text: string) => void;
  small?: boolean;
}) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  if (!canOfferVoice()) return null;
  return (
    <>
      <Pressable
        onPress={() => {
          Keyboard.dismiss();
          setOpen(true);
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={`Voice typing: ${label}`}
        className={`${small ? 'h-8 w-8' : 'h-11 w-11'} items-center justify-center rounded-full active:bg-primary-soft`}
      >
        <Icon name="mic-outline" size={small ? 20 : 24} color={colors.primary} />
      </Pressable>
      <VoiceSheet
        visible={open}
        label={label}
        field={field}
        onClose={() => setOpen(false)}
        onAdd={(text) => {
          setOpen(false);
          onText(text);
        }}
      />
    </>
  );
}

type PanelProps = {
  label: string;
  field: VoiceField;
  onClose: () => void;
  onAdd: (text: string) => void;
};

/** Voice typing, sliding up from the bottom: speak, check the words, then add them. */
export function VoiceSheet({ visible, ...props }: PanelProps & { visible: boolean }) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={props.onClose}>
      {/* Mounted only while open, so the microphone is let go when it closes. */}
      {visible ? <SheetForAccount {...props} /> : null}
    </Modal>
  );
}

/** Signed in, StudyMe AI's choices are offered once the server says it's on. */
function SheetForAccount(props: PanelProps) {
  const user = useOptionalAccount()?.user ?? null;
  return user ? <SheetWithAi userId={user.id} {...props} /> : <VoicePanel {...props} ai={null} />;
}

function SheetWithAi({ userId, ...props }: PanelProps & { userId: string }) {
  const status = useAiStatus(userId);
  return <VoicePanel {...props} ai={{ ready: status.data?.enabled === true }} />;
}

/** `ai`: null = signed out; otherwise whether StudyMe AI can be asked. */
function VoicePanel({ label, field, onClose, onAdd, ai }: PanelProps & { ai: { ready: boolean } | null }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const db = useSQLiteContext();
  const updateUsage = useUpdateAiUsage();
  const web = Platform.OS === 'web';

  // The language and choices picked last time on this device (null while they're read).
  const [prefs, setPrefs] = useState<VoicePrefs | null>(null);
  useEffect(() => {
    let live = true;
    getVoicePrefs(db).then(
      (saved) => live && setPrefs(saved),
      () => live && setPrefs(DEFAULT_VOICE_PREFS),
    );
    return () => {
      live = false;
    };
  }, [db]);

  const lang = prefs?.lang ?? defaultSpeechLanguage(deviceLanguage());
  const { status, heard, problem, hint, start, stop, cancel, clear } = useDictation(lang);
  const [picking, setPicking] = useState<'speak' | 'write' | null>(null);
  const [result, setResult] = useState<{ text: string; key: string } | null>(null);
  const [working, setWorking] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const scroll = useRef<ScrollViewInstance>(null);

  // Listen as soon as it opens, in the language picked last time.
  const begun = useRef(false);
  useEffect(() => {
    if (prefs && !begun.current) {
      begun.current = true;
      void start();
    }
  }, [prefs, start]);

  // Another language: listen again in it, once the last words in the old one are in. `start`
  // changes with the language, so this runs once it's picked as well as when listening ends.
  const restart = useRef(false);
  useEffect(() => {
    if (restart.current && status === 'idle') {
      restart.current = false;
      void start();
    }
  }, [status, start]);

  const aiReady = ai?.ready === true;
  const style = aiReady ? fitStyle(prefs?.style ?? 'words', field) : 'words';
  const to = aiReady && prefs?.to && !sameLanguage(lang, prefs.to) ? prefs.to : null;
  const wantsAi = needsAi(style, to);

  const said = spokenPunctuation(heardText(heard), lang).trim();
  const doneText = spokenPunctuation(heard.done, lang);
  const liveText = spokenPunctuation(heard.live, lang);
  // StudyMe AI's version of exactly this: speaking more or changing a choice sets it aside.
  const key = JSON.stringify([said, style, to, field]);
  const made = result?.key === key ? result.text : null;
  const cannot = problem === 'update' || problem === 'browser';
  const busy = status === 'starting' || status === 'stopping';

  function choose(next: Partial<VoicePrefs>) {
    const merged = { ...(prefs ?? DEFAULT_VOICE_PREFS), ...next };
    setPrefs(merged);
    setVoicePrefs(db, merged).catch(() => {});
  }

  function speakIn(tag: string) {
    setPicking(null);
    if (tag === lang) return;
    choose({ lang: tag });
    if (status === 'listening') stop();
    else if (status === 'starting') cancel();
    restart.current = true;
  }

  function toggleMic() {
    if (status === 'listening') stop();
    else if (status === 'idle') {
      setAiError(null);
      void start();
    }
  }

  function close() {
    cancel();
    onClose();
  }

  async function add() {
    // What's on screen is what goes in, even mid-sentence.
    if (status !== 'idle') cancel();
    if (!said) return;
    if (!wantsAi) return onAdd(said);
    if (made !== null) return onAdd(made);
    setWorking(true);
    setAiError(null);
    try {
      const answer = await runAi('voice_text', { text: said, style, field, spoken: languageName(lang), ...(to ? { to } : {}) });
      updateUsage(answer.usage);
      setResult({ text: answer.text, key });
    } catch (error) {
      setAiError(error instanceof AiRequestError ? error.message : 'Something went wrong. Please try again.');
    } finally {
      setWorking(false);
    }
  }

  const statusText = problem
    ? problemMessage(problem, { web, language: languageName(lang) })
    : (hint ??
      (status === 'starting'
        ? 'Getting the microphone ready…'
        : status === 'listening'
          ? 'Listening… Tap the red button when you’re done.'
          : status === 'stopping'
            ? 'Finishing…'
            : said
              ? 'Tap the microphone to say more.'
              : 'Tap the microphone and speak.'));
  const addLabel = working ? 'Writing…' : !wantsAi || made !== null ? 'Add' : aiActionLabel(style, to);
  const canAdd = Boolean(said) && !working && !cannot;

  return (
    <>
      <Pressable
        className="flex-1 bg-black/50"
        // Words already heard aren't lost to a stray tap: Cancel closes it then.
        onPress={said ? undefined : close}
        accessibilityLabel="Close voice typing"
      />
      <View
        className="w-full self-center rounded-t-3xl border-t border-line bg-page px-4 pt-2"
        style={{ maxWidth: scaled(560), paddingBottom: insets.bottom + scaled(12) }}
      >
        <View className="mb-3 h-1 w-10 self-center rounded-full bg-line" />

        {picking === 'speak' ? (
          <OptionList
            title="I speak"
            options={SPEECH_LANGUAGES.map((l) => ({ value: l.tag, label: l.name }))}
            value={lang}
            onPick={speakIn}
            onBack={() => setPicking(null)}
          />
        ) : picking === 'write' ? (
          <OptionList
            title="Write it in"
            options={[{ value: null, label: 'The language I speak' }, ...WRITE_LANGUAGES.map((name) => ({ value: name, label: name }))]}
            value={to}
            onPick={(name) => {
              setPicking(null);
              choose({ to: name });
            }}
            onBack={() => setPicking(null)}
          />
        ) : (
          <View className="gap-3">
            <View className="flex-row items-center gap-2 px-1">
              <View className="flex-1">
                <Text className="text-lg font-bold text-ink">Voice typing</Text>
                <Text className="text-sm text-muted" numberOfLines={1}>
                  {label}
                </Text>
              </View>
              {cannot ? null : (
                <Pill
                  icon="language-outline"
                  text={languageName(lang)}
                  accessibilityLabel={`I speak ${languageName(lang)}. Change`}
                  onPress={() => setPicking('speak')}
                />
              )}
            </View>

            {cannot ? null : (
              <ScrollView
                ref={scroll}
                onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
                style={{ maxHeight: scaled(220) }}
                className="rounded-2xl border border-line bg-card"
                contentContainerClassName="min-h-20 px-4 py-3"
              >
                {made !== null ? (
                  <View className="gap-2">
                    <View className="flex-row items-center gap-1.5">
                      <Icon name="sparkles" size={14} color={colors.primary} />
                      <Text className="text-xs font-bold uppercase tracking-wide text-primary">{aiResultLabel(style, to)}</Text>
                    </View>
                    {field === 'line' ? <Text className="text-base text-ink">{made}</Text> : <RichText text={made} />}
                  </View>
                ) : said ? (
                  <Text className="text-base leading-6 text-ink" accessibilityLabel={`Heard: ${said}`}>
                    {doneText}
                    {doneText && liveText ? ' ' : ''}
                    <Text className="text-muted">{liveText}</Text>
                  </Text>
                ) : (
                  <Text className="text-base text-faint">{status === 'listening' ? 'Start speaking…' : 'Your words appear here.'}</Text>
                )}
              </ScrollView>
            )}

            {made !== null ? (
              <SmallLink text="Add my words instead" onPress={() => onAdd(said)} />
            ) : said && status === 'idle' ? (
              <SmallLink text="Start again" onPress={clear} />
            ) : null}

            <View className="items-center gap-2">
              {cannot ? null : (
                <Pressable
                  onPress={toggleMic}
                  disabled={busy || working}
                  accessibilityRole="button"
                  accessibilityLabel={status === 'listening' ? 'Stop listening' : said ? 'Say more' : 'Start listening'}
                  className={`h-16 w-16 items-center justify-center rounded-full ${
                    status === 'listening' ? 'bg-alert' : 'bg-primary active:bg-primary-dark'
                  }`}
                >
                  {busy ? (
                    <ActivityIndicator color={colors.white} />
                  ) : (
                    <Icon name={status === 'listening' ? 'stop' : 'mic'} size={30} color={colors.white} />
                  )}
                </Pressable>
              )}
              <Text className={`px-2 text-center text-sm ${problem ? 'text-alert' : 'text-muted'}`} accessibilityLiveRegion="polite">
                {statusText}
              </Text>
              {problem === 'blocked' ? (
                <Button label="Open settings" icon="settings-outline" variant="secondary" onPress={() => void Linking.openSettings()} />
              ) : null}
            </View>

            {cannot ? null : ai === null ? (
              <Text className="px-1 text-center text-xs text-muted">
                Sign in to have StudyMe AI tidy up, translate or make notes of what you say.
              </Text>
            ) : ai.ready ? (
              <View className="gap-2 rounded-2xl bg-surface p-3">
                <Chips
                  label="Write as"
                  options={stylesFor(field).map((s) => ({ value: s.style, label: s.label }))}
                  value={style}
                  onChange={(next) => choose({ style: next })}
                />
                <Pill
                  icon="swap-horizontal"
                  text={`Write in: ${to ?? 'the language I speak'}`}
                  accessibilityLabel={`Write in ${to ?? 'the language I speak'}. Change`}
                  onPress={() => setPicking('write')}
                />
              </View>
            ) : null}

            {aiError ? (
              <View className="gap-2 rounded-2xl border border-alert/40 bg-alert/10 p-3">
                <Text className="text-sm leading-5 text-ink">{aiError}</Text>
                <SmallLink text="Add my words instead" onPress={() => onAdd(said)} />
              </View>
            ) : null}

            {cannot ? (
              <Button label="Close" variant="secondary" onPress={close} />
            ) : (
              <View className="flex-row gap-3">
                <Pressable
                  onPress={close}
                  accessibilityRole="button"
                  className="flex-1 items-center justify-center rounded-2xl border border-line bg-card py-3.5 active:bg-surface"
                >
                  <Text className="text-base font-semibold text-ink">Cancel</Text>
                </Pressable>
                <Pressable
                  onPress={() => void add()}
                  disabled={!canAdd}
                  accessibilityRole="button"
                  accessibilityLabel={addLabel}
                  accessibilityState={{ disabled: !canAdd }}
                  style={{ flex: 1.4 }}
                  className={`flex-row items-center justify-center gap-2 rounded-2xl px-3 py-3.5 ${
                    canAdd ? 'bg-cta active:bg-cta-dark' : 'bg-cta/40'
                  }`}
                >
                  {working ? (
                    <ActivityIndicator color={colors.white} />
                  ) : (
                    <Icon name={wantsAi && made === null ? 'sparkles' : 'checkmark'} size={20} color={colors.white} />
                  )}
                  <Text className="shrink text-base font-semibold text-white" numberOfLines={1}>
                    {addLabel}
                  </Text>
                </Pressable>
              </View>
            )}
            {/* Credits left, as on the other AI screens: before choosing, and what it took after. */}
            {aiReady ? <AiUsageLine /> : null}
          </View>
        )}
      </View>
    </>
  );
}

/** A small rounded button that shows a choice and opens its list. */
function Pill({
  icon,
  text,
  accessibilityLabel,
  onPress,
}: {
  icon: IconName;
  text: string;
  accessibilityLabel: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      className="max-w-full flex-row items-center gap-1.5 self-start rounded-full border border-line bg-card px-3 py-1.5 active:bg-surface"
    >
      <Icon name={icon} size={16} color={colors.primary} />
      <Text className="shrink text-sm font-semibold text-ink" numberOfLines={1}>
        {text}
      </Text>
      <Icon name="chevron-down" size={14} color={colors.muted} />
    </Pressable>
  );
}

function SmallLink({ text, onPress }: { text: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={8} className="self-start px-1 py-0.5 active:opacity-60">
      <Text className="text-sm font-semibold text-primary">{text}</Text>
    </Pressable>
  );
}

/** A list to pick one from (the languages), in place of the rest of the sheet. */
function OptionList<T extends string | null>({
  title,
  options,
  value,
  onPick,
  onBack,
}: {
  title: string;
  options: { value: T; label: string }[];
  value: T;
  onPick: (value: T) => void;
  onBack: () => void;
}) {
  const colors = useColors();
  const { height } = useWindowDimensions();
  return (
    <View className="gap-2">
      <View className="flex-row items-center gap-1">
        <IconButton icon="chevron-back" label="Back" onPress={onBack} />
        <Text className="flex-1 text-lg font-bold text-ink">{title}</Text>
      </View>
      <ScrollView style={{ maxHeight: height * 0.6 }} className="rounded-2xl bg-surface" accessibilityRole="radiogroup">
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value ?? '-'}
              onPress={() => onPick(option.value)}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              accessibilityLabel={option.label}
              className="flex-row items-center gap-3 px-4 py-3 active:bg-line"
            >
              <Text className={`flex-1 text-base ${selected ? 'font-bold text-primary' : 'text-ink'}`}>{option.label}</Text>
              {selected ? <Icon name="checkmark" size={20} color={colors.primary} /> : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
