import type { AppNotification } from "@lp/contracts";
import type { Translator } from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, usePathname } from "expo-router";
import { useContext, useState } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { getApiClient } from "@/lib/api-client";
import { useDailyQuestionContext } from "@/lib/daily-question-overlay";
import { useI18n } from "@/lib/i18n";
import {
  NOTIFICATIONS_KEY,
  useDismissNotification,
  useNotifications,
} from "@/lib/notifications-data";
import { fontSizes, fontWeights, radii, shadows, spacing } from "@/lib/theme";
import { makeStyles, useThemeColors } from "@/lib/theme-context";
import { BellIcon, CloseIcon } from "@/lib/ui/icons";

/** The bell: the mobile half of apps/web/src/components/notifications.tsx,
 * same rules. */

// The lesson reader is a reading surface with its own top notch -- the same
// rule as web.
const LESSON_ROUTE = /^\/learn\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// As wide as a bubble ever gets, the web half's 380px.
const BUBBLE_MAX_WIDTH = 380;

function actorName(t: Translator["t"], item: AppNotification): string {
  return item.actor?.display_name || t("notifications.someone");
}

export function notificationWording(
  t: Translator["t"],
  item: AppNotification,
): { text: string; action: string } {
  switch (item.kind) {
    case "daily_question":
      return {
        text: t("notifications.dailyQuestion"),
        action: t("notifications.dailyQuestionAction"),
      };
    case "challenge_received":
      return {
        text: t("notifications.challengeReceived", { name: actorName(t, item) }),
        action: t("notifications.challengeReceivedAction"),
      };
    case "new_follower":
      return {
        text: t("notifications.newFollower", { name: actorName(t, item) }),
        action: t("notifications.newFollowerAction"),
      };
    case "announcement":
      return {
        text: t("notifications.announcement", { title: item.post_title ?? "" }),
        action: t("notifications.announcementAction"),
      };
    case "plan_today":
      return {
        text: t("notifications.planToday", { count: item.lesson_count ?? 0 }),
        action: t("notifications.planTodayAction"),
      };
    case "plan_replanned":
      return {
        text: t("notifications.planReplanned", { count: item.lesson_count ?? 0 }),
        action: t("notifications.planReplannedAction"),
      };
  }
}

function notificationHref(item: AppNotification): string | null {
  switch (item.kind) {
    case "daily_question":
      return null;
    case "challenge_received":
      return "/exams";
    case "new_follower":
      return item.actor ? `/profile/${item.actor.id}` : "/profile/people";
    case "announcement":
      return "/feed";
    case "plan_today":
    case "plan_replanned":
      return "/plan";
  }
}

/** The bell in the top-right corner and, under it, each open notification
 * as a bubble, newest on top. A bubble closes on its own ×, after its
 * action, or with "Clear all"; the bell folds the stack away and back. */
export function NotificationBell() {
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  // The context rather than `useSafeAreaInsets()`, which throws when no
  // provider is mounted (see lib/overlay.tsx).
  const insets = useContext(SafeAreaInsetsContext);
  const { height, width } = useWindowDimensions();
  const reading = LESSON_ROUTE.test(usePathname());
  const daily = useDailyQuestionContext();
  const { data: items = [] } = useNotifications();
  const dismiss = useDismissNotification();
  const clear = useMutation({
    mutationFn: () => getApiClient().dismissAllNotifications(),
    onMutate: () => queryClient.setQueryData<AppNotification[]>(NOTIFICATIONS_KEY, []),
    onError: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });
  // With notifications turned off in Settings the bell still collects them,
  // but nothing pops open on its own.
  const me = useQuery({ queryKey: ["me"], queryFn: () => getApiClient().getMe() });
  const popUp = me.data?.settings.notifications_enabled ?? true;

  // Opened or folded with the bell; null follows the setting. Something new
  // arriving goes back to the setting, so a fresh notification still pops.
  const [opened, setOpened] = useState<boolean | null>(null);
  const newest = items[0]?.id ?? null;
  const [seenNewest, setSeenNewest] = useState(newest);
  if (newest !== seenNewest) {
    setSeenNewest(newest);
    if (newest !== null) setOpened(null);
  }

  if (reading) return null;

  function act(item: AppNotification) {
    dismiss.mutate(item.id);
    if (item.kind === "daily_question" && item.for_date) {
      daily.open(item.for_date);
      return;
    }
    const href = notificationHref(item);
    if (href) router.push(href as never);
  }

  // Notifications open on their own as the setting allows; "all caught up"
  // only ever appears because the bell was pressed for it, which is why the
  // empty case asks for `opened` rather than falling back to `popUp`. The
  // bell was pressable with nothing to show before this and simply did
  // nothing, there being no empty state to show -- though its words had been
  // written and translated, and were sitting unused.
  const showing = items.length > 0 ? (opened ?? popUp) : opened === true;
  const top = (insets?.top ?? 0) + spacing.sm;
  // Worked out rather than written as a percentage -- the web half computes
  // this too (`w-[min(380px,calc(100vw-48px))]`), and for the same reason.
  // `corner` aligns its children to its end, so the stack it holds is sized
  // by its content; a bubble asking for "100%" of that was asking for a share
  // of a width that was waiting on the answer. Yoga resolved it to `auto`,
  // the row shrank to its longest word, and each notification arrived as a
  // column of one-word lines. `corner` is inset by spacing.md on each side,
  // so that is the room a bubble has.
  const bubbleWidth = Math.min(BUBBLE_MAX_WIDTH, width - spacing.md * 2);
  return (
    <View style={[styles.corner, { top }]} pointerEvents="box-none">
      <Pressable
        onPress={() => setOpened(!showing)}
        accessibilityRole="button"
        accessibilityLabel={
          items.length > 0
            ? t("notifications.bellWithCount", { count: items.length })
            : t("notifications.bell")
        }
        accessibilityState={{ expanded: showing }}
        hitSlop={4}
        style={styles.bell}
      >
        <BellIcon size={19} color={colors.foreground} />
        {items.length > 0 && (
          <View style={styles.badge} pointerEvents="none">
            <Text style={styles.badgeText}>{items.length > 9 ? "9+" : items.length}</Text>
          </View>
        )}
      </Pressable>

      {showing && (
        <ScrollView
          style={[styles.stackScroll, { maxHeight: height - top - 140 }]}
          contentContainerStyle={styles.stack}
          accessibilityLabel={t("notifications.bell")}
        >
          {items.map((item) => {
            const { text, action } = notificationWording(t, item);
            return (
              <View
                key={item.id}
                testID="notification"
                style={[styles.bubble, { width: bubbleWidth }]}
                accessibilityRole="alert"
                accessibilityLiveRegion="polite"
              >
                <View style={styles.bubbleDot} />
                <Text style={styles.bubbleText}>{text}</Text>
                <Pressable
                  onPress={() => act(item)}
                  accessibilityRole="button"
                  accessibilityLabel={action}
                  style={({ pressed }) => [styles.action, pressed && styles.actionPressed]}
                >
                  <Text style={styles.actionText}>{action}</Text>
                </Pressable>
                <Pressable
                  onPress={() => dismiss.mutate(item.id)}
                  accessibilityRole="button"
                  accessibilityLabel={t("notifications.close")}
                  hitSlop={8}
                  style={styles.close}
                >
                  <CloseIcon size={16} color={colors.mutedForeground} />
                </Pressable>
              </View>
            );
          })}
          {items.length === 0 && (
            // No dot, which means "new", and no ×: the bell that opened this
            // folds it away again.
            <View
              testID="notification-empty"
              style={[styles.bubble, styles.emptyBubble, { width: bubbleWidth }]}
              accessibilityLiveRegion="polite"
            >
              <Text style={styles.emptyText}>{t("notifications.empty")}</Text>
            </View>
          )}
          {items.length > 1 && (
            <Pressable
              onPress={() => clear.mutate()}
              accessibilityRole="button"
              style={({ pressed }) => [styles.clear, pressed && styles.actionPressed]}
            >
              <Text style={styles.clearText}>{t("notifications.clearAll")}</Text>
            </Pressable>
          )}
        </ScrollView>
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  corner: {
    position: "absolute",
    right: spacing.md,
    left: spacing.md,
    alignItems: "flex-end",
    gap: spacing.xs,
  },
  bell: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    alignItems: "center",
    justifyContent: "center",
    ...shadows.dot,
  },
  badge: {
    position: "absolute",
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: fontWeights.extrabold,
    color: colors.background,
  },
  // Without this the scroll view takes `corner`'s `alignItems: "flex-end"` as
  // its own `alignSelf` and shrink-wraps what it holds, leaving the bubbles
  // inside no width to be a share of.
  stackScroll: {
    alignSelf: "stretch",
  },
  stack: {
    alignItems: "flex-end",
    gap: spacing.xs,
    paddingBottom: spacing.xs,
  },
  bubble: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.xs,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    ...shadows.md,
  },
  // Nothing sits to the right of the words here, so the padding the × left
  // room for would read as the bubble leaning left.
  emptyBubble: {
    paddingRight: spacing.md,
  },
  emptyText: {
    flex: 1,
    paddingVertical: spacing.xs,
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.semibold,
    color: colors.mutedForeground,
  },
  bubbleDot: {
    width: 8,
    height: 8,
    borderRadius: radii.full,
    backgroundColor: colors.accent,
  },
  bubbleText: {
    flex: 1,
    paddingVertical: spacing.xs,
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  action: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
  },
  actionPressed: {
    backgroundColor: colors.muted,
  },
  actionText: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.semibold,
    color: colors.accent,
  },
  close: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  clear: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  clearText: {
    fontSize: fontSizes.xs,
    fontWeight: fontWeights.bold,
    color: colors.mutedForeground,
  },
}));
