import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Text } from 'react-native';

import { AccountScreen, ActionButton, Card, CardTitle, Message } from '@/components/account/account-ui';
import { OfferCard, useTakeOffer, type Notice } from '@/components/account/offers';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { useAccount } from '@/providers/account';
import { OffersApiError, unlockOffer } from '@/services/offers-api';

// An offer's link (studyme://offer/<code>, or <web app>/offer/<code>, from the server's page at
// <server>/offer/<code>): opens the offer for the signed-in account, as typing its code on Plans does,
// to take it here. A guest is asked to sign in first.

/** URL: /offer/<code>. */
export default function OfferLinkScreen() {
  const params = useLocalSearchParams<{ code: string | string[] }>();
  const code = (Array.isArray(params.code) ? (params.code[0] ?? '') : (params.code ?? '')).trim().toUpperCase();
  const { user } = useAccount();
  // The account screen shows its own wait while the saved session is checked.
  return <AccountScreen signedIn={false}>{user ? <OpenOffer code={code} userId={user.id} /> : <SignInFirst code={code} />}</AccountScreen>;
}

function SignInFirst({ code }: { code: string }) {
  const colors = useDashboardColors();
  return (
    <Card>
      <CardTitle title="Sign in to get this offer" detail={`Offer code: ${code}`} />
      <Text className="text-sm" style={{ color: colors.ink }}>
        Offers are for StudyMeAI accounts. Sign in, or make an account, then come back here. You can also type the code on the Plans screen.
      </Text>
      <ActionButton label="Sign in" icon="log-in-outline" onPress={() => router.push('/account')} />
    </Card>
  );
}

/** Asking again helps only when the server couldn't be reached or failed. */
const worthRetrying = (error: unknown) => !(error instanceof OffersApiError) || error.code === 'offline' || error.status >= 500;

function OpenOffer({ code, userId }: { code: string; userId: string }) {
  const colors = useDashboardColors();
  // Opening it marks it opened for the account, so it's asked for once per visit: not again on focus, and
  // not from a cache the next time the link is opened.
  const opened = useQuery({
    queryKey: ['offer-code', userId, code],
    queryFn: () => unlockOffer(code),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const { take, taking } = useTakeOffer(userId);
  const [notice, setNotice] = useState<Notice | null>(null);
  const taken = notice?.tone === 'success';

  if (opened.isPending) return <ActivityIndicator className="mt-16" color={colors.accent} accessibilityLabel="Opening the offer" />;
  if (!opened.data) {
    return (
      <Card>
        <CardTitle title="Can't open this offer" detail={`Offer code: ${code}`} />
        <Message tone="error">{opened.error?.message ?? 'Something went wrong. Try again.'}</Message>
        {worthRetrying(opened.error) ? <ActionButton label="Try again" icon="refresh" tone="plain" onPress={() => void opened.refetch()} /> : null}
        <ActionButton label="See plans" icon="pricetags-outline" tone="plain" onPress={() => router.replace('/plans')} />
      </Card>
    );
  }
  const offer = opened.data;
  return (
    <>
      <OfferCard
        offer={offer}
        busy={taking === offer.id}
        onTake={
          taken
            ? undefined
            : () => {
                setNotice(null);
                void take(offer).then(setNotice);
              }
        }
      />
      {notice ? <Message tone={notice.tone}>{notice.text}</Message> : null}
      <ActionButton label={taken ? 'See your plan' : 'See plans'} icon="pricetags-outline" tone="plain" onPress={() => router.replace('/plans')} />
    </>
  );
}
