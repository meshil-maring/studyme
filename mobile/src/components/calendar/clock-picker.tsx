import { useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View, type GestureResponderEvent } from 'react-native';

import { Button, Icon, IconButton, scaled, useColors } from '@/components/ui';
import { duration, showTime } from '@/lib/path-view';
import { uses24Hour } from '@/lib/time-format';

import { NO_WEB_FOCUS_RING } from './form-parts';

const NOON = 12 * 60;
const DAY_END = 24 * 60;
const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];
/** How far out the numbers sit, and the size of the circle on the picked one, as parts of the dial. */
const RING = 0.39;
const KNOB = 0.17;
/** The 24-hour face has a second ring inside, for 13 to 00. */
const INNER_RING = 0.25;

const two = (n: number) => String(n).padStart(2, '0');

/** Which of the dial's twelve places a touch is nearest to: 0 at the top, then clockwise. */
export function dialPlace(x: number, y: number, size: number): number {
  const turn = Math.atan2(x - size / 2, size / 2 - y) / (2 * Math.PI);
  return (Math.round(turn * 12) + 12) % 12;
}

/** Whether a touch is on the inner ring of the 24-hour face. */
export const onInnerRing = (x: number, y: number, size: number) => Math.hypot(x - size / 2, y - size / 2) < (size * (RING + INNER_RING)) / 2;

type Props = {
  title: string;
  /** Minutes after midnight; the end of the day (1440) shows as 12:00 am (00:00). */
  value: number;
  /** For an end time: the start it has to come after. 12:00 am is then the end of the day. */
  after?: number;
  onClose: () => void;
  onSet: (minute: number) => void;
};

/**
 * Picks a time on a clock face: tap or drag to the hour, then it turns to the minutes (in fives).
 * The keyboard button types an exact time instead. Picking an end time, it says how long that
 * makes the session and won't take one before the start.
 */
export function ClockPicker({ visible, ...props }: Props & { visible: boolean }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={props.onClose}>
      {/* Mounted only while open, so it starts from the current time. */}
      {visible ? <ClockForm {...props} /> : null}
    </Modal>
  );
}

/** A time in a form: its name, and the time as a button that opens the clock. */
export function ClockField({ label, title = label, value, onChange }: { label: string; title?: string; value: number; onChange: (minute: number) => void }) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  return (
    <View className="flex-row items-center justify-between gap-3">
      <Text className="flex-1 text-base font-semibold text-ink">{label}</Text>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={`${label} ${showTime(value)}. Change`}
        className="flex-row items-center gap-2 rounded-xl bg-primary-soft px-4 py-2.5 active:bg-line"
      >
        <Icon name="time-outline" size={18} color={colors.primary} />
        <Text className="text-lg font-extrabold text-primary">{showTime(value)}</Text>
      </Pressable>
      <ClockPicker
        visible={open}
        title={title}
        value={value}
        onClose={() => setOpen(false)}
        onSet={(minute) => {
          onChange(minute);
          setOpen(false);
        }}
      />
    </View>
  );
}

function ClockForm({ title, value, after, onClose, onSet }: Props) {
  const screen = useWindowDimensions();
  const [time, setTime] = useState(value % DAY_END);
  const [part, setPart] = useState<'hour' | 'minute'>('hour');
  /** What's in the two boxes while typing; null = on the clock face. */
  const [typed, setTyped] = useState<{ hour: string; minute: string } | null>(null);

  // Picked once as it opens, like the time.
  const [full] = useState(uses24Hour);
  const half = time < NOON ? 0 : NOON;
  const hour = Math.floor(time / 60); // 0 to 23
  const minute = time % 60;
  const hourText = full ? two(hour) : two(hour % 12 || 12);
  const hourPattern = full ? /^([01]?\d|2[0-3])$/ : /^(0?[1-9]|1[0-2])$/;
  const isTime = (t: { hour: string; minute: string }) => hourPattern.test(t.hour) && /^[0-5]?\d$/.test(t.minute);

  const typedOk = typed === null || isTime(typed);
  const result = after !== undefined && time === 0 ? DAY_END : time;
  const longEnough = after === undefined || result > after;
  const problem = !typedOk ? `Type an hour from ${full ? '0 to 23' : '1 to 12'} and minutes from 0 to 59.` : !longEnough ? `It has to end after ${showTime(after)}.` : null;

  const type = (next: { hour: string; minute: string }) => {
    setTyped(next);
    if (!isTime(next)) return;
    setTime((full ? Number(next.hour) * 60 : half + (Number(next.hour) % 12) * 60) + Number(next.minute));
  };
  const toggleTyping = () => setTyped(typed ? null : { hour: hourText, minute: two(minute) });

  // On the 24-hour face 1 to 12 are outside, 13 to 00 inside.
  const pick = (place: number, inner: boolean) => {
    if (part === 'minute') setTime(hour * 60 + place * 5);
    else if (full) setTime((inner ? (place === 0 ? 0 : place + 12) : place || 12) * 60 + minute);
    else setTime(half + place * 60 + minute);
  };
  const step = (by: number) => {
    if (part === 'minute') setTime(hour * 60 + ((Math.round(minute / 5) + by + 12) % 12) * 5);
    else if (full) setTime(((hour + by + 24) % 24) * 60 + minute);
    else setTime(half + ((hour + by + 12) % 12) * 60 + minute);
  };

  // A phone on its side has no room for the dial below the time.
  const side = screen.width > screen.height && screen.height < 560;
  const dial = Math.round(Math.max(180, Math.min(scaled(400), screen.width - 88, side ? screen.height - 60 : screen.height - 380)));

  return (
    <View className={`flex-1 items-center px-5 ${typed ? 'justify-start' : 'justify-center'}`} style={typed ? { paddingTop: screen.height * 0.12 } : undefined}>
      <Pressable className="absolute inset-0 bg-black/50" onPress={onClose} accessibilityLabel="Close" />
      <View className="w-full overflow-hidden rounded-3xl border border-line bg-card" style={{ maxWidth: side && !typed ? 640 : scaled(500), maxHeight: '94%' }}>
        <ScrollView scrollEnabled={typed !== null} keyboardShouldPersistTaps="handled" contentContainerClassName="p-5">
          <View className={side && !typed ? 'flex-row items-center gap-5' : 'gap-5'}>
            <View className={`gap-4 ${side && !typed ? 'flex-1' : ''}`}>
              <Text accessibilityRole="header" className="text-base font-bold text-ink">
                {title}
              </Text>
              <View className="flex-row items-center gap-2">
                {typed ? (
                  <>
                    <TypeBox label="Hour" value={typed.hour} autoFocus onChange={(h) => type({ ...typed, hour: h })} />
                    <Colon />
                    <TypeBox label="Minutes" value={typed.minute} onChange={(m) => type({ ...typed, minute: m })} />
                  </>
                ) : (
                  <>
                    <TimeBox label="Hour" text={hourText} on={part === 'hour'} onPress={() => setPart('hour')} />
                    <Colon />
                    <TimeBox label="Minutes" text={two(minute)} on={part === 'minute'} onPress={() => setPart('minute')} />
                  </>
                )}
                {full ? null : (
                  <View className="ml-1 h-20 w-16 overflow-hidden rounded-2xl bg-surface" accessibilityRole="radiogroup" accessibilityLabel="Morning or afternoon">
                    <Half label="am" on={half === 0} onPress={() => setTime(time % NOON)} />
                    <Half label="pm" on={half === NOON} onPress={() => setTime((time % NOON) + NOON)} />
                  </View>
                )}
              </View>
              {problem || after !== undefined ? (
                <Text accessibilityLiveRegion="polite" className={`text-center text-sm font-semibold ${problem ? 'text-alert' : 'text-calm'}`}>
                  {problem ?? `${duration(result - (after ?? 0))} of study`}
                </Text>
              ) : null}
            </View>

            {typed ? null : (
              <Dial
                size={dial}
                part={part}
                at={part === 'hour' ? hour % 12 : minute / 5}
                inner={part === 'hour' && full ? (hour === 0 || hour > 12 ? 'picked' : 'there') : null}
                spoken={part === 'hour' ? `${hourText} o’clock` : `${minute} minutes`}
                onPick={pick}
                onStep={step}
                onDone={() => setPart('minute')}
              />
            )}
          </View>

          <View className="mt-5 flex-row items-center gap-2">
            <IconButton icon={typed ? 'time-outline' : 'keypad-outline'} label={typed ? 'Use the clock' : 'Type the time'} onPress={toggleTyping} />
            <View className="flex-1" />
            <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Cancel" className="rounded-2xl px-4 py-3 active:bg-surface">
              <Text className="text-base font-semibold text-muted">Cancel</Text>
            </Pressable>
            <Button label="Set time" disabled={problem !== null} onPress={() => onSet(result)} />
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

/** The clock face. A touch anywhere on it, or a drag round it, moves the hand to the nearest number. */
function Dial({
  size,
  part,
  at,
  inner,
  spoken,
  onPick,
  onStep,
  onDone,
}: {
  size: number;
  part: 'hour' | 'minute';
  /** Where the hand points, in twelfths; between two numbers for a typed minute like 7. */
  at: number;
  /** The second ring, 13 to 00: there or not, and whether the hand points to it. */
  inner: 'there' | 'picked' | null;
  /** Where the hand points, for screen readers. */
  spoken: string;
  onPick: (place: number, inner: boolean) => void;
  /** One number on or back, for screen readers. */
  onStep: (by: number) => void;
  /** The finger has lifted. */
  onDone: () => void;
}) {
  const colors = useColors();
  const ring = size * (inner === 'picked' ? INNER_RING : RING);
  const knob = Math.round(size * KNOB);
  const middle = size / 2;
  const spot = (place: number, radius: number) => {
    const angle = (place / 12) * 2 * Math.PI;
    return { left: middle + radius * Math.sin(angle) - knob / 2, top: middle - radius * Math.cos(angle) - knob / 2, width: knob, height: knob };
  };
  const touch = ({ nativeEvent: { locationX: x, locationY: y } }: GestureResponderEvent) => onPick(dialPlace(x, y, size), inner !== null && onInnerRing(x, y, size));

  return (
    <View
      className="self-center rounded-full bg-surface"
      style={[{ width: size, height: size }, Platform.OS === 'web' ? ({ cursor: 'pointer', touchAction: 'none', userSelect: 'none' } as object) : null]}
      onStartShouldSetResponder={() => true}
      onMoveShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderGrant={touch}
      onResponderMove={touch}
      onResponderRelease={onDone}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={part === 'hour' ? 'Clock, hour' : 'Clock, minutes'}
      accessibilityValue={{ text: spoken }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => onStep(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
    >
      {/* Nothing inside takes the touch, so its place is always measured from the dial's corner. */}
      <View className="absolute inset-0" style={{ pointerEvents: 'none' }}>
        <View style={{ position: 'absolute', left: middle - 1.5, top: middle - ring, width: 3, height: ring * 2, transform: [{ rotate: `${at * 30}deg` }] }}>
          <View style={{ height: ring, backgroundColor: colors.primary }} />
        </View>
        <View className="absolute rounded-full bg-primary" style={{ left: middle - 5, top: middle - 5, width: 10, height: 10 }} />
        <View className="absolute rounded-full bg-primary" style={spot(at, ring)} />
        {(part === 'hour' ? HOURS : MINUTES).map((n, place) => (
          <View key={n} className="absolute items-center justify-center" style={spot(place, size * RING)}>
            <Text className={`text-base font-semibold ${place === at && inner !== 'picked' ? 'text-white' : 'text-ink'}`}>{part === 'hour' ? n : two(n)}</Text>
          </View>
        ))}
        {inner
          ? HOURS.map((n, place) => (
              <View key={`inner ${n}`} className="absolute items-center justify-center" style={spot(place, size * INNER_RING)}>
                <Text className={`text-sm font-semibold ${place === at && inner === 'picked' ? 'text-white' : 'text-muted'}`}>{two((n + 12) % 24)}</Text>
              </View>
            ))
          : null}
      </View>
    </View>
  );
}

const Colon = () => <Text className="text-3xl font-extrabold text-muted">:</Text>;

function TimeBox({ label, text, on, onPress }: { label: string; text: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={`${label} ${text}`}
      className={`h-20 flex-1 items-center justify-center rounded-2xl ${on ? 'bg-primary' : 'bg-surface active:bg-line'}`}
    >
      <Text className={`text-4xl font-extrabold ${on ? 'text-white' : 'text-ink'}`}>{text}</Text>
    </Pressable>
  );
}

function TypeBox({ label, value, autoFocus, onChange }: { label: string; value: string; autoFocus?: boolean; onChange: (text: string) => void }) {
  return (
    <TextInput
      value={value}
      onChangeText={(text) => onChange(text.replace(/\D/g, ''))}
      autoFocus={autoFocus}
      selectTextOnFocus
      keyboardType="number-pad"
      maxLength={2}
      accessibilityLabel={label}
      style={NO_WEB_FOCUS_RING}
      className="h-20 min-w-0 flex-1 rounded-2xl border-2 border-line bg-surface text-center text-4xl font-extrabold text-ink focus:border-primary"
    />
  );
}

function Half({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      accessibilityLabel={label}
      className={`flex-1 items-center justify-center ${on ? 'bg-primary' : 'active:bg-line'}`}
    >
      <Text className={`text-base font-bold ${on ? 'text-white' : 'text-muted'}`}>{label}</Text>
    </Pressable>
  );
}
