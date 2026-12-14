import { plural } from "../../plural";

export const notifications = {
  bell: "Notifications",
  bellWithCount: plural({
    one: "Notifications, {count} new",
    other: "Notifications, {count} new",
  }),
  empty: "You're all caught up.",
  clearAll: "Clear all",
  close: "Close notification",
  someone: "Someone",
  dailyQuestion: "Question of the day available",
  dailyQuestionAction: "Answer it",
  challengeReceived: "{name} challenged you to beat their score",
  challengeReceivedAction: "See challenge",
  newFollower: "{name} started following you",
  newFollowerAction: "View profile",
  announcement: "New announcement: {title}",
  announcementAction: "Read it",
  planToday: plural({
    one: "Today's plan: {count} lesson waiting",
    other: "Today's plan: {count} lessons waiting",
  }),
  planTodayAction: "Open plan",
  planReplanned: plural({
    one: "Your plan moved {count} unfinished lesson to the coming days",
    other: "Your plan moved {count} unfinished lessons to the coming days",
  }),
  planReplannedAction: "See plan",
};
