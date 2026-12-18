"use client";

import type { AppNotification } from "@lp/contracts";
import type { Translator } from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

import { useDailyQuestionContext } from "@/components/daily-question-overlay";
import { BellIcon, CloseIcon } from "@/components/icons";
import { LESSON_ROUTE } from "@/components/sidebar";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";
import { NOTIFICATIONS_KEY, useDismissNotification, useNotifications } from "@/lib/notifications";

type Wording = { text: string; action: string };

function actorName(t: Translator["t"], item: AppNotification): string {
  return item.actor?.display_name || t("notifications.someone");
}

export function notificationWording(t: Translator["t"], item: AppNotification): Wording {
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

/** Where a notification's action leads, or null when it opens in place. */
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

/** The bell in the top-right corner, and under it each open notification as
 * a bubble, newest on top. A bubble closes on its own ×, after its action,
 * or with "Clear all"; the bell folds the stack away and back. Hidden over
 * the lesson reader, whose top edge belongs to its own notch. */
export function NotificationBell() {
  const { t } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const reading = LESSON_ROUTE.test(usePathname() ?? "");
  const daily = useDailyQuestionContext();
  const { data: items = [] } = useNotifications();
  // With notifications turned off in Settings the bell still collects them,
  // but nothing pops open on its own.
  const me = useQuery({ queryKey: ["me"], queryFn: () => getBrowserApiClient().getMe() });
  const popUp = me.data?.settings.notifications_enabled ?? true;
  const dismiss = useDismissNotification();
  const clear = useMutation({
    mutationFn: () => getBrowserApiClient().dismissAllNotifications(),
    onMutate: () => queryClient.setQueryData<AppNotification[]>(NOTIFICATIONS_KEY, []),
    onError: () => queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_KEY }),
  });

  // Opened or folded with the bell; null follows the setting. Something new
  // arriving goes back to the setting, so a fresh notification still pops --
  // adjusted during render, not in an effect, so it never paints folded first.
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
    if (href) router.push(href);
  }

  // Notifications open on their own as the setting allows; "all caught up"
  // only ever appears because the bell was pressed for it, which is why the
  // empty case asks for `opened` rather than falling back to `popUp`. The
  // bell was clickable with nothing to show before this and simply did
  // nothing, there being no empty state to show -- though its words had been
  // written and translated, and were sitting unused.
  const showing = items.length > 0 ? (opened ?? popUp) : opened === true;
  return (
    <div className="pointer-events-none fixed top-[calc(9px+env(safe-area-inset-top,0px))] right-md z-[70] flex max-w-[calc(100vw-32px)] flex-col items-end gap-xs">
      <button
        type="button"
        aria-label={
          items.length > 0
            ? t("notifications.bellWithCount", { count: items.length })
            : t("notifications.bell")
        }
        aria-expanded={showing}
        onClick={() => setOpened(!showing)}
        className="pointer-events-auto relative inline-flex h-[38px] w-[38px] items-center justify-center rounded-full border border-border bg-background text-foreground shadow-dot transition-colors hover:bg-muted"
      >
        <BellIcon size={19} />
        {items.length > 0 && (
          <span
            aria-hidden
            className="absolute -top-1 -right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-[11px] leading-none font-extrabold text-background"
          >
            {items.length > 9 ? "9+" : items.length}
          </span>
        )}
      </button>

      {/* Never scrolls sideways: the bubbles slide in from the right, which
          would otherwise flash a horizontal scrollbar as each one arrives. */}
      {showing && (
        <ul
          aria-label={t("notifications.bell")}
          className="pointer-events-auto m-0 flex max-h-[calc(100vh-80px)] list-none flex-col items-end gap-xs overflow-x-hidden overflow-y-auto p-0 pr-1 pb-2 pl-2"
        >
          {items.map((item) => (
            <NotificationBubble
              key={item.id}
              item={item}
              onAct={() => act(item)}
              onClose={() => dismiss.mutate(item.id)}
            />
          ))}
          {items.length === 0 && (
            /* No dot, which means "new", and no ×: the bell that opened this
               folds it away again. */
            <li
              role="status"
              className="flex w-[min(380px,calc(100vw-48px))] animate-[drawer-in-right_0.25s_ease] items-center rounded-lg border border-border bg-background px-md py-1.5 shadow-bubble motion-reduce:animate-none"
            >
              <span className="min-w-0 flex-1 px-xs py-1 text-toc leading-snug font-semibold text-muted-foreground">
                {t("notifications.empty")}
              </span>
            </li>
          )}
          {items.length > 1 && (
            <li>
              <button
                type="button"
                onClick={() => clear.mutate()}
                className="rounded-full border border-border bg-background px-md py-1 text-caption font-bold text-muted-foreground shadow-bubble transition-colors hover:bg-muted hover:text-foreground"
              >
                {t("notifications.clearAll")}
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** One bubble: what happened, in plain text, and its action as the one
 * thing to click. */
function NotificationBubble({
  item,
  onAct,
  onClose,
}: {
  item: AppNotification;
  onAct: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { text, action } = notificationWording(t, item);
  return (
    <li
      role="status"
      className="flex w-[min(380px,calc(100vw-48px))] animate-[drawer-in-right_0.25s_ease] items-center gap-xs rounded-lg border border-border bg-background py-1.5 pr-1.5 pl-md shadow-bubble motion-reduce:animate-none"
    >
      <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden />
      <span className="min-w-0 flex-1 px-xs py-1 text-toc leading-snug font-bold text-foreground">
        {text}
      </span>
      <button
        type="button"
        onClick={onAct}
        className="shrink-0 rounded-full px-sm py-1 text-toc font-semibold text-accent transition-colors hover:bg-muted"
      >
        {action}
      </button>
      <button
        type="button"
        aria-label={t("notifications.close")}
        onClick={onClose}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <CloseIcon size={16} />
      </button>
    </li>
  );
}
