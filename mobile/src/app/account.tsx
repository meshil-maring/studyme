import { useRef, useState, type ReactNode, type Ref } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextInputInstance,
  type TextStyle,
} from "react-native";

import {
  AccountNotices,
  ProfileHeader,
  ProgressCard,
  SignOutButton,
} from "@/components/account/account-home";
import { SectionTitle } from "@/components/account/account-ui";
import { PlanCard } from "@/components/account/plan-card";
import { PlanUsersCard, showsPlanUsers } from "@/components/account/plan-users";
import { RewardAdOffer } from "@/components/ads/reward-ad";
import { AccountSettingsLinks } from "@/components/account/settings-links";
import { useDashboardColors } from "@/components/stats/dashboard-theme";
import { ProfileSummary } from "@/components/stats/profile-summary";
import { useSignOut } from "@/hooks/use-sign-out";
import { useProfile } from "@/services/account-api";
import { isAddedUserEmail } from "@/lib/added-user";
import { usePlanUsers } from "@/services/members-api";
import { useMyPlan } from "@/services/plans-api";
import { Button, Icon, type IconName, useColors } from "@/components/ui";
import { useAccount } from "@/providers/account";
import { authClient } from "@/services/auth-client";
import { syncedAgo } from "@/lib/dates";
import { useServerConfig } from "@/services/queries";
import {
  DEFAULT_PASSWORD_MIN,
  type SocialProvider,
} from "@/services/sync-api";

const NO_WEB_FOCUS_RING = { outlineStyle: "none" } as unknown as TextStyle;

const PROVIDERS: Record<SocialProvider, { label: string; icon: IconName }> = {
  google: { label: "Google", icon: "logo-google" },
  microsoft: { label: "Microsoft", icon: "logo-microsoft" },
  facebook: { label: "Facebook", icon: "logo-facebook" },
};

/** URL: /account — sign in, or see the account and its sync. */
export default function AccountScreen() {
  const colors = useColors();
  const { user, isPending } = useAccount();
  if (isPending) {
    return (
      <View className="flex-1 items-center justify-center bg-page">
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  return user ? <SignedIn /> : <SignInForm />;
}

// --- signed in ---------------------------------------------------------------------

function SignedIn() {
  const colors = useDashboardColors();
  const { user, syncStatus, syncError, lastSyncedAt, syncNow } = useAccount();
  const profile = useProfile(user?.id ?? null);
  // A user the main account added to its plan: no email, password or devices of its own.
  const addedBy = profile.data?.addedBy ?? null;
  const added = addedBy !== null || isAddedUserEmail(user?.email);
  const { signingOut, signOut: onSignOut } = useSignOut({ mainName: added ? (addedBy?.name ?? "The main account") : null });
  // Missing (hidden) on a server from before plans.
  const plan = useMyPlan(user?.id ?? null);
  // Users on one plan (Pro, Pro Max); missing (hidden) on a server from before them.
  const members = usePlanUsers(user?.id ?? null);
  const [refreshing, setRefreshing] = useState(false);
  if (!user) return null;

  const failed = syncStatus === "error";
  const syncing = syncStatus === "syncing";
  const status = syncing
    ? "Syncing…"
    : failed
      ? (syncError ?? "Sync failed.")
      : lastSyncedAt
        ? `Synced ${syncedAgo(lastSyncedAt)}`
        : "Not synced yet";

  /** Pull to refresh: the profile and plan again, and a sync. */
  async function refresh() {
    setRefreshing(true);
    try {
      await Promise.allSettled([profile.refetch(), plan.refetch(), members.refetch(), syncNow()]);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <ScrollView
      className="flex-1"
      style={{ backgroundColor: colors.page }}
      contentContainerClassName="w-full max-w-xl self-center p-5 pb-10 gap-6"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void refresh()}
          tintColor={colors.accent}
          colors={[colors.accent]}
        />
      }
    >
      <View className="gap-3">
        <ProfileHeader
          profile={profile.data}
          name={user.name}
          email={user.email}
          sync={{ status, failed, syncing, onSync: () => void syncNow() }}
        />
        <AccountNotices profile={profile.data} />
      </View>

      <Section title="Your progress">
        <ProgressCard />
      </Section>

      {plan.data ? (
        <Section title="Your plan">
          <PlanCard mine={plan.data} />
          {plan.data.plan.ads ? <RewardAdOffer /> : null}
        </Section>
      ) : null}

      {showsPlanUsers(members.data) ? (
        <Section title="Users on this plan">
          <PlanUsersCard data={members.data} />
        </Section>
      ) : null}

      <Section title="Account settings">
        <AccountSettingsLinks profile={profile.data} added={added} />
      </Section>

      <SignOutButton signingOut={signingOut} onPress={onSignOut} />
    </ScrollView>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View className="gap-2">
      <SectionTitle>{title}</SectionTitle>
      {children}
    </View>
  );
}

// --- sign in / create account ------------------------------------------------------

type Mode = "sign-in" | "sign-up" | "forgot";

function Field({
  inputRef,
  ...props
}: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  /** A password: hidden, with a Show/Hide button. */
  secure?: boolean;
  keyboard?: "email-address" | "default";
  autoComplete?: "email" | "password" | "new-password" | "name";
  placeholder?: string;
  /** "next" moves on to the following field; "go" submits the form. */
  returnKeyType?: "next" | "go";
  onSubmitEditing?: () => void;
  inputRef?: Ref<TextInputInstance>;
}) {
  const colors = useColors();
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(false);
  return (
    <View className="gap-1.5">
      <Text className="text-sm font-semibold text-ink">{props.label}</Text>
      <View className="justify-center">
        <TextInput
          ref={inputRef}
          accessibilityLabel={props.label}
          placeholder={props.placeholder}
          returnKeyType={props.returnKeyType}
          onSubmitEditing={props.onSubmitEditing}
          submitBehavior={props.returnKeyType === "next" ? "submit" : undefined}
          value={props.value}
          onChangeText={props.onChangeText}
          secureTextEntry={props.secure && !shown}
          keyboardType={props.keyboard}
          autoComplete={props.autoComplete}
          autoCapitalize={
            props.keyboard === "email-address" || props.secure
              ? "none"
              : "words"
          }
          autoCorrect={false}
          placeholderTextColor={colors.faint}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={{
            ...NO_WEB_FOCUS_RING,
            borderWidth: 1.5,
            borderColor: focused ? colors.primary : colors.line,
            backgroundColor: focused ? colors.card : colors.surface,
          }}
          className={`rounded-xl px-4 py-3 text-base text-ink ${props.secure ? "pr-14" : ""}`}
        />
        {props.secure ? (
          <Pressable
            onPress={() => setShown((s) => !s)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={shown ? "Hide password" : "Show password"}
            className="absolute right-2 h-10 w-10 items-center justify-center rounded-full active:bg-line"
          >
            <Icon
              name={shown ? "eye-off-outline" : "eye-outline"}
              size={22}
              color={colors.muted}
            />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function SignInForm() {
  const colors = useColors();
  const [mode, setMode] = useState<Mode>("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [socialBusy, setSocialBusy] = useState<SocialProvider | null>(null);
  /** Forgot password: the email the reset link was sent to. */
  const [resetSentTo, setResetSentTo] = useState<string | null>(null);
  const emailRef = useRef<TextInputInstance>(null);
  const passwordRef = useRef<TextInputInstance>(null);

  // Until the server answers, only email sign-in is shown. If it can't be reached, say so
  // (with a retry) rather than quietly leaving out Google and the others.
  const serverConfig = useServerConfig();
  const providers = serverConfig.data?.providers ?? [];
  const passwordMin =
    serverConfig.data?.passwordMinLength ?? DEFAULT_PASSWORD_MIN;
  const configFailed = serverConfig.isError && !serverConfig.isFetching;

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setResetSentTo(null);
  }

  /** Forgot password: emails a link to choose a new one (it opens a page on the server). */
  async function sendResetLink() {
    setError(null);
    const address = email.trim();
    if (!/^\S+@\S+\.\S+$/.test(address)) {
      setError("Enter the email you signed up with.");
      return;
    }
    setBusy(true);
    try {
      const result = await authClient.requestPasswordReset({ email: address });
      if (result.error)
        setError(
          result.error.message ?? "Something went wrong. Please try again.",
        );
      else setResetSentTo(address);
    } catch {
      setError(
        "Could not reach the server. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (mode === "forgot") return sendResetLink();
    setError(null);
    if (!email.trim() || !password || (mode === "sign-up" && !name.trim())) {
      setError("Please fill in every field.");
      return;
    }
    if (mode === "sign-up" && password.length < passwordMin) {
      setError(`Use at least ${passwordMin} characters for your password.`);
      return;
    }
    setBusy(true);
    try {
      const result =
        mode === "sign-up"
          ? await authClient.signUp.email({
              name: name.trim(),
              email: email.trim(),
              password,
            })
          : await authClient.signIn.email({ email: email.trim(), password });
      if (result.error)
        setError(
          result.error.message ?? "Something went wrong. Please try again.",
        );
    } catch {
      setError(
        "Could not reach the server. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  /** Opens the provider's sign-in page; on phones it comes back to the app when done. */
  async function signInWith(provider: SocialProvider) {
    setError(null);
    setSocialBusy(provider);
    const callbackURL =
      Platform.OS === "web" ? `${window.location.origin}/account` : "/account";
    try {
      const result = await authClient.signIn.social({ provider, callbackURL });
      if (result?.error)
        setError(
          result.error.message ??
            `${PROVIDERS[provider].label} sign-in failed.`,
        );
    } catch {
      setError(
        "Could not reach the server. Check your connection and try again.",
      );
    } finally {
      setSocialBusy(null);
    }
  }

  return (
    <ScrollView
      className="flex-1 bg-page"
      contentContainerClassName="w-full max-w-xl self-center p-5 gap-4"
      keyboardShouldPersistTaps="handled"
    >
      <View className="gap-1">
        <Text className="text-2xl font-extrabold text-ink">
          {mode === "sign-in"
            ? "Welcome back"
            : mode === "sign-up"
              ? "Create your account"
              : "Reset your password"}
        </Text>
        <Text className="text-base text-muted">
          {mode === "forgot"
            ? "Enter the email you signed up with. We'll send you a link to choose a new password."
            : mode === "sign-in"
              ? "Sign in to back up your decks and notes and use them on every device."
              : "Free. Back up your decks and notes, use them on every device, and connect AI apps to StudyMeAI."}
        </Text>
      </View>

      {mode === "forgot" ? null : providers.length > 0 ? (
        <>
          <View className="gap-3">
            {providers.map((provider) => (
              <Button
                key={provider}
                label={
                  socialBusy === provider
                    ? "Opening…"
                    : `Continue with ${PROVIDERS[provider].label}`
                }
                icon={PROVIDERS[provider].icon}
                variant="secondary"
                onPress={() => void signInWith(provider)}
                disabled={socialBusy !== null}
              />
            ))}
          </View>
          <View className="flex-row items-center gap-3">
            <View className="h-px flex-1 bg-line" />
            <Text className="text-sm text-muted">or use your email</Text>
            <View className="h-px flex-1 bg-line" />
          </View>
        </>
      ) : configFailed ? (
        <Pressable
          onPress={() => void serverConfig.refetch()}
          accessibilityRole="button"
          accessibilityLabel="Google sign-in is unavailable right now. Retry"
          className="flex-row items-center gap-2 rounded-xl px-1 py-1 active:opacity-60"
        >
          <Icon name="cloud-offline-outline" size={16} color={colors.muted} />
          <Text className="flex-1 text-xs text-muted" numberOfLines={1}>
            Google sign-in is unavailable right now
          </Text>
          <Icon name="refresh" size={14} color={colors.primary} />
          <Text className="text-xs font-semibold text-primary">Retry</Text>
        </Pressable>
      ) : null}

      {mode === "forgot" ? null : (
        <View
          className="flex-row rounded-2xl bg-surface p-1"
          accessibilityRole="tablist"
        >
          {(["sign-in", "sign-up"] as const).map((m) => (
            <Pressable
              key={m}
              onPress={() => switchMode(m)}
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === m }}
              className={`flex-1 items-center rounded-xl py-2.5 ${mode === m ? "bg-card" : ""}`}
            >
              <Text
                className={`text-base font-semibold ${mode === m ? "text-ink" : "text-muted"}`}
              >
                {m === "sign-in" ? "Sign in" : "Create account"}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      {mode === "sign-up" ? (
        <Field
          label="Name"
          value={name}
          onChangeText={setName}
          autoComplete="name"
          placeholder="Your name"
          returnKeyType="next"
          onSubmitEditing={() => emailRef.current?.focus()}
        />
      ) : null}
      <Field
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboard="email-address"
        autoComplete="email"
        placeholder="you@example.com"
        inputRef={emailRef}
        returnKeyType={mode === "forgot" ? "go" : "next"}
        onSubmitEditing={() =>
          mode === "forgot" ? void submit() : passwordRef.current?.focus()
        }
      />
      {mode === "forgot" ? null : (
        <Field
          label="Password"
          value={password}
          onChangeText={setPassword}
          secure
          autoComplete={mode === "sign-up" ? "new-password" : "password"}
          placeholder={
            mode === "sign-up" ? `At least ${passwordMin} characters` : undefined
          }
          inputRef={passwordRef}
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
        />
      )}
      {mode === "sign-in" ? (
        <Pressable
          onPress={() => switchMode("forgot")}
          accessibilityRole="button"
          hitSlop={6}
          className="-mt-2 self-end py-1"
        >
          <Text className="text-sm font-semibold text-primary">
            Forgot password?
          </Text>
        </Pressable>
      ) : null}

      {resetSentTo ? (
        <View
          accessibilityLiveRegion="polite"
          className="flex-row gap-3 rounded-xl bg-surface p-4"
        >
          <Icon name="mail-outline" size={22} color={colors.primary} />
          <Text className="flex-1 text-sm text-ink">
            {`If ${resetSentTo} has a StudyMeAI account, a link to choose a new password is on its way. It works for 1 hour. Check your spam folder too.`}
          </Text>
        </View>
      ) : null}

      {error ? (
        <View
          accessibilityRole="alert"
          className="flex-row items-start gap-2 rounded-xl bg-surface px-3 py-2.5"
        >
          <Icon name="alert-circle-outline" size={18} color={colors.alert} />
          <Text className="flex-1 text-sm text-alert">{error}</Text>
        </View>
      ) : null}

      {/* PLACEHOLDER (Gate 4, legal): links to the terms and the privacy policy for sign-up, and what
          signing up says about them, once they are written (backend/docs/legal). Nothing until then. */}
      <Button
        label={
          busy
            ? "Please wait…"
            : mode === "sign-in"
              ? "Sign in"
              : mode === "sign-up"
                ? "Create account"
                : resetSentTo
                  ? "Send the link again"
                  : "Send reset link"
        }
        onPress={() => void submit()}
        disabled={busy}
      />
      {mode === "forgot" ? (
        <Pressable
          onPress={() => switchMode("sign-in")}
          accessibilityRole="button"
          className="items-center py-2"
        >
          <Text className="text-sm font-semibold text-primary">
            Back to sign in
          </Text>
        </Pressable>
      ) : null}

      {/* A guest's progress is on this device; signing in or signing up keeps it. */}
      {mode === "forgot" ? null : (
        <View className="mt-4 gap-3">
          <View className="gap-0.5">
            <Text className="text-base font-bold text-ink">
              Your progress on this device
            </Text>
            <Text className="text-sm text-muted">
              {mode === "sign-in"
                ? "It moves into your account when you sign in."
                : "It moves into your new account."}
            </Text>
          </View>
          <ProfileSummary compact />
        </View>
      )}
    </ScrollView>
  );
}
