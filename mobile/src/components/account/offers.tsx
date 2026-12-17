import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { ActionButton, Card, Field, Message, SectionTitle } from '@/components/account/account-ui';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { Icon } from '@/components/ui';
import { dayText, indianGroups } from '@/lib/plans';
import { adsKey } from '@/services/ads-api';
import { aiStatusKey } from '@/services/ai-api';
import { offerKeys, takeOffer, unlockOffer, useOffers, type Offer } from '@/services/offers-api';
import { planKeys } from '@/services/plans-api';

// Offers (services/offers-api.ts, backend src/offers): a plan free for some days, which StudyMeAI sets up
// for every account, for accounts that have never bought a plan, for a share of accounts, or for whoever
// has its code or link (app/offer/[code].tsx), with a number of places and an end day when it likes.
// Shown on Plans to main accounts only: a user added to a plan shares the main account's plan.
// PLACEHOLDER (Gate 4, billing): an offer that sells a plan for less through Google Play is never listed,
// since nothing can be bought in the app yet; the server doesn't give one out while billing is off.

/** A line under the offers: what happened, or what went wrong. */
export type Notice = { tone: 'success' | 'error' | 'info'; text: string };

/** "30 days", "1 place", "1,00,000 places". */
const count = (n: number, word: string) => `${indianGroups(n)} ${n === 1 ? word : `${word}s`}`;

/** "30 days of Pro, free." */
export function givesText(offer: Offer): string {
  return offer.gives === 'days' ? `${count(offer.days ?? 0, 'day')} of ${offer.plan.name}, free.` : `${offer.plan.name} for less, bought through Google Play.`;
}

/**
 * "Take it by 31 December 2026." and "12 places left.", when the offer has an end or a number of places.
 * An offer ends at midnight, India time, after its last day, so the day shown is the one before.
 */
export function offerFacts(offer: Offer): string[] {
  const facts: string[] = [];
  if (offer.endsAt) facts.push(`Take it by ${dayText(new Date(Date.parse(offer.endsAt) - 1).toISOString())}.`);
  if (offer.placesLeft !== null) facts.push(`${count(offer.placesLeft, 'place')} left.`);
  return facts;
}

/** "Done! 30 days of Pro are yours." */
const takenText = (offer: Offer) => `Done! ${count(offer.days ?? 0, 'day')} of ${offer.plan.name} ${offer.days === 1 ? 'is' : 'are'} yours.`;

/** An offer this app can't take: one that sells a plan through Google Play. */
export const playOfferText = (offer: Offer) => `This offer is for buying ${offer.plan.name} for less, which this version of the app can't do yet.`;

/**
 * Takes an offer of free days. The plan the server gives back goes straight to Plans and Account; the
 * AI credits and ads are asked for again, and so are the offers (it was taken, or it's full or over).
 */
export function useTakeOffer(userId: string) {
  const client = useQueryClient();
  const [taking, setTaking] = useState<string | null>(null);
  async function take(offer: Offer): Promise<Notice> {
    setTaking(offer.id);
    try {
      const plan = await takeOffer(offer.id);
      if (plan) client.setQueryData(planKeys.mine(userId), plan);
      else void client.invalidateQueries({ queryKey: planKeys.mine(userId) });
      void client.invalidateQueries({ queryKey: aiStatusKey(userId) });
      void client.invalidateQueries({ queryKey: adsKey(userId) });
      return { tone: 'success', text: takenText(offer) };
    } catch (error) {
      return { tone: 'error', text: error instanceof Error ? error.message : "Couldn't take the offer. Try again." };
    } finally {
      setTaking(null);
      void client.invalidateQueries({ queryKey: offerKeys.all });
    }
  }
  return { take, taking };
}

/** One offer: what it gives, until when, how many places are left, and a button to take it. */
export function OfferCard({ offer, onTake, busy, disabled }: { offer: Offer; onTake?: () => void; busy?: boolean; disabled?: boolean }) {
  const colors = useDashboardColors();
  return (
    <View className="gap-3 rounded-3xl p-5" style={{ backgroundColor: colors.card, borderWidth: 2, borderColor: colors.accent }}>
      <View className="flex-row items-center gap-2">
        <Icon name="pricetag-outline" size={16} color={colors.accent} />
        <Text className="text-xs font-bold uppercase tracking-wider" style={{ color: colors.accent }}>
          Offer
        </Text>
      </View>
      <Text accessibilityRole="header" className="text-lg font-bold" style={{ color: colors.ink }}>
        {offer.title}
      </Text>
      <Text className="text-base font-semibold" style={{ color: colors.ink }}>
        {givesText(offer)}
      </Text>
      {offer.details ? (
        <Text className="text-sm" style={{ color: colors.ink }}>
          {offer.details}
        </Text>
      ) : null}
      {offerFacts(offer).map((fact) => (
        <Text key={fact} className="text-sm" style={{ color: colors.muted }}>
          {fact}
        </Text>
      ))}
      {offer.gives === 'play' ? (
        <Message tone="info">{playOfferText(offer)}</Message>
      ) : onTake ? (
        <ActionButton label={`Get ${count(offer.days ?? 0, 'day')} of ${offer.plan.name}`} icon="gift-outline" onPress={onTake} busy={busy} disabled={disabled} />
      ) : null}
    </View>
  );
}

/**
 * Plans' offers: the ones this account sees, and a box to type an offer's code. For a main account
 * only: Plans leaves it out for a user added to a plan.
 */
export function OffersSection({ userId }: { userId: string }) {
  const offers = useOffers(userId);
  const { take, taking } = useTakeOffer(userId);
  const [notice, setNotice] = useState<Notice | null>(null);
  const shown = (offers.data ?? []).filter((offer) => offer.gives === 'days');
  return (
    <>
      {shown.length > 0 ? <SectionTitle>Offers for you</SectionTitle> : null}
      {shown.map((offer) => (
        <OfferCard
          key={offer.id}
          offer={offer}
          busy={taking === offer.id}
          disabled={taking !== null}
          onTake={() => {
            setNotice(null);
            void take(offer).then(setNotice);
          }}
        />
      ))}
      {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
      <OfferCode userId={userId} onOpened={setNotice} />
    </>
  );
}

/** "I have an offer code": opens an offer by its code, which then shows with the others. */
function OfferCode({ userId, onOpened }: { userId: string; onOpened: (notice: Notice) => void }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = code.trim().length >= 3 && !busy;

  async function use() {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    try {
      const offer = await unlockOffer(code.trim());
      client.setQueryData<Offer[]>(offerKeys.mine(userId), (old) => (old?.some((o) => o.id === offer.id) ? old : [offer, ...(old ?? [])]));
      void client.invalidateQueries({ queryKey: offerKeys.mine(userId) });
      setCode('');
      setOpen(false);
      onOpened(offer.gives === 'days' ? { tone: 'success', text: `The code opened “${offer.title}”, above.` } : { tone: 'info', text: playOfferText(offer) });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Couldn't use the code. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) return <ActionButton label="I have an offer code" icon="pricetag-outline" tone="plain" onPress={() => setOpen(true)} />;
  return (
    <Card>
      <Field
        label="Offer code"
        value={code}
        onChangeText={setCode}
        capitalize="characters"
        autoComplete="off"
        maxLength={32}
        placeholder="DIWALI"
        onSubmitEditing={() => void use()}
      />
      {problem ? <Message tone="error">{problem}</Message> : null}
      <ActionButton label="Use code" icon="lock-open-outline" onPress={() => void use()} busy={busy} disabled={code.trim().length < 3} />
    </Card>
  );
}
