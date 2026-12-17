import { ActivityIndicator, Text, View } from 'react-native';

import { AccountScreen, ActionButton, Card, CardTitle, Message } from '@/components/account/account-ui';
import { OffersSection } from '@/components/account/offers';
import { planStatus } from '@/components/account/plan-card';
import { useDashboardColors } from '@/components/stats/dashboard-theme';
import { Icon } from '@/components/ui';
import { planLines, priceText } from '@/lib/plans';
import { useAccount } from '@/providers/account';
import { useMyPlan, usePlans } from '@/services/plans-api';

/**
 * URL: /plans — every plan, what it gives and costs, and which one is yours, with the offers for a main
 * account (components/account/offers.tsx). Open to guests too.
 */
export default function PlansScreen() {
  const colors = useDashboardColors();
  const { user } = useAccount();
  const plans = usePlans();
  const mine = useMyPlan(user?.id ?? null);
  const yours = mine.data;

  return (
    <AccountScreen signedIn={false}>
      {yours ? (
        <Card>
          <CardTitle title={`You're on ${yours.plan.name}`} detail={planStatus(yours) ?? undefined} />
        </Card>
      ) : null}

      {/* Offers are for the plan, so a user added to one sees none: the main account takes them. */}
      {user && yours && !yours.sharedBy ? <OffersSection userId={user.id} /> : null}

      {/* PLACEHOLDER (Gate 4, billing): buying a plan through Google Play billing (the server's side is
          built and off, backend/docs/billing-design.md), links to the terms, and whatever the prices must
          say about taxes (backend/docs/legal). Until then no plan can be bought, and the prices are
          shown as they are. */}
      <Message tone="info">Paid plans can&apos;t be bought in the app yet.</Message>

      {plans.isPending ? (
        <ActivityIndicator className="mt-8" color={colors.accent} accessibilityLabel="Loading" />
      ) : plans.error || !plans.data ? (
        <Card>
          <Message tone="error">{plans.error?.message ?? "The plans couldn't be loaded. Try again later."}</Message>
          <ActionButton label="Try again" icon="refresh" tone="plain" onPress={() => void plans.refetch()} />
        </Card>
      ) : (
        plans.data.plans.map((plan) => {
          const current = yours?.plan.id === plan.id;
          return (
            <View
              key={plan.id}
              accessibilityLabel={`${plan.name}${current ? (yours?.source === 'trial' ? ', your free trial' : ', your plan') : ''}. ${priceText(plan)}.`}
              className="gap-3 rounded-3xl p-5"
              style={{ backgroundColor: colors.card, borderWidth: current ? 2 : 1, borderColor: current ? colors.accent : colors.line }}
            >
              <View className="flex-row items-center justify-between gap-2">
                <Text accessibilityRole="header" className="text-lg font-bold" style={{ color: colors.ink }}>
                  {plan.name}
                </Text>
                {current ? (
                  <Text className="rounded-full px-2.5 py-1 text-xs font-bold" style={{ backgroundColor: colors.accent, color: colors.onAccent }}>
                    {yours?.source === 'trial' ? 'Your free trial' : 'Your plan'}
                  </Text>
                ) : null}
              </View>
              <Text className="text-base font-semibold" style={{ color: colors.ink }}>
                {priceText(plan)}
              </Text>
              {planLines(plan).map((line) => (
                <View key={line.text} className="flex-row items-start gap-3">
                  <Icon name={line.icon} size={18} color={colors.accent} />
                  <Text className="flex-1 text-sm" style={{ color: colors.ink }}>
                    {line.text}
                  </Text>
                </View>
              ))}
            </View>
          );
        })
      )}

      <Text className="px-1 text-sm" style={{ color: colors.muted }}>
        Each AI request uses AI credits, and the AI screens show how many. You get your plan&apos;s credits again every day at
        midnight, India time. Prices are in Indian rupees.
      </Text>
    </AccountScreen>
  );
}
