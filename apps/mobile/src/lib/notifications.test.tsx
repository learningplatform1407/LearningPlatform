import type { AppNotification } from "@lp/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { Dimensions, StyleSheet } from "react-native";

import { DailyQuestionProvider } from "@/lib/daily-question-overlay";
import { NotificationBell } from "@/lib/notifications";
import { spacing } from "@/lib/theme";

const mockListNotifications = jest.fn();
const mockDismissNotification = jest.fn();
const mockDismissAllNotifications = jest.fn();
const mockGetDailyQuestion = jest.fn();
const mockGetDailyQuestionCalendar = jest.fn();
const mockGetMe = jest.fn();
const mockPush = jest.fn();
let mockPathname = "/learn";

jest.mock("@/lib/api-client", () => ({
  getApiClient: () => ({
    listNotifications: mockListNotifications,
    dismissNotification: mockDismissNotification,
    dismissAllNotifications: mockDismissAllNotifications,
    getDailyQuestion: mockGetDailyQuestion,
    getDailyQuestionCalendar: mockGetDailyQuestionCalendar,
    getMe: mockGetMe,
  }),
}));

jest.mock("expo-router", () => ({
  router: { push: (...args: unknown[]) => mockPush(...args) },
  usePathname: () => mockPathname,
}));

const TODAY = "2026-10-13";

function notification(overrides: Partial<AppNotification>): AppNotification {
  return {
    id: "n1",
    kind: "daily_question",
    created_at: "2026-10-13T09:00:00Z",
    actor: null,
    challenge_id: null,
    post_id: null,
    post_title: null,
    for_date: null,
    plan_id: null,
    lesson_count: null,
    ...overrides,
  };
}

const NEWEST_FIRST: AppNotification[] = [
  notification({
    id: "n3",
    kind: "new_follower",
    actor: { id: "u1", display_name: "Bea", avatar_url: null },
  }),
  notification({ id: "n2", kind: "plan_today", plan_id: "p1", lesson_count: 2 }),
  notification({ id: "n1", kind: "daily_question", for_date: TODAY }),
];

function renderBell() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <DailyQuestionProvider>
        <NotificationBell />
      </DailyQuestionProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockPathname = "/learn";
  mockListNotifications.mockReset().mockResolvedValue(NEWEST_FIRST);
  mockDismissNotification.mockReset().mockResolvedValue(undefined);
  mockDismissAllNotifications.mockReset().mockResolvedValue(undefined);
  mockGetDailyQuestion.mockReset().mockResolvedValue({
    for_date: TODAY,
    server_today: TODAY,
    answerable: true,
    question: {
      id: "q1",
      prompt: "Which of these are prime?",
      kind: "single",
      difficulty: "easy",
      points_possible: 1,
      options: [{ id: "o1", text: "2" }],
    },
    attempt: null,
  });
  mockGetDailyQuestionCalendar.mockReset().mockResolvedValue({ server_today: TODAY, days: [] });
  mockGetMe.mockReset().mockResolvedValue({ settings: { notifications_enabled: true } });
  mockPush.mockReset();
});

test("the bell counts what's open and stacks it newest first", async () => {
  renderBell();

  expect(await screen.findByLabelText("Notifications, 3 new")).toBeTruthy();
  const texts = await screen.findAllByText(/following you|plan:|Question of the day/);
  expect(texts.map((node) => node.props.children)).toEqual([
    "Bea started following you",
    "Today's plan: 2 lessons waiting",
    "Question of the day available",
  ]);
});

test("a notification is given its width in points, not a share of its parent", async () => {
  renderBell();

  const bubbles = await screen.findAllByTestId("notification");
  expect(bubbles).toHaveLength(3);
  // `corner` aligns its children to its end, so the stack holding these is
  // sized by what is inside it -- and `width: "100%"` against that resolves
  // to `auto`, which shrinks the row to its longest word and leaves every
  // notification a column of one-word lines, unreadable. The web half
  // computes its width for the same reason.
  const room = Math.min(380, Dimensions.get("window").width - spacing.md * 2);
  for (const bubble of bubbles) {
    expect(StyleSheet.flatten(bubble.props.style).width).toBe(room);
  }
});

test("the action opens today's question and closes the notification", async () => {
  renderBell();

  fireEvent.press(await screen.findByRole("button", { name: "Answer it" }));

  expect(await screen.findByText("Which of these are prime?")).toBeTruthy();
  await waitFor(() => expect(mockDismissNotification).toHaveBeenCalledWith("n1"));
});

test("an action leads to its screen", async () => {
  renderBell();

  fireEvent.press(await screen.findByRole("button", { name: "Open plan" }));

  expect(mockPush).toHaveBeenCalledWith("/plan");
  await waitFor(() => expect(mockDismissNotification).toHaveBeenCalledWith("n2"));
});

test("each one closes on its own, or all at once", async () => {
  renderBell();

  const [first] = await screen.findAllByRole("button", { name: "Close notification" });
  fireEvent.press(first!);
  await waitFor(() => expect(mockDismissNotification).toHaveBeenCalledWith("n3"));
  await waitFor(() => expect(screen.queryByText("Bea started following you")).toBeNull());

  fireEvent.press(screen.getByRole("button", { name: "Clear all" }));
  await waitFor(() => expect(mockDismissAllNotifications).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryAllByLabelText("Close notification")).toHaveLength(0));
  expect(screen.getByLabelText("Notifications")).toBeTruthy();
});

test("an empty bell says so, but only when asked", async () => {
  mockListNotifications.mockResolvedValue([]);
  renderBell();

  const bell = await screen.findByLabelText("Notifications");
  await waitFor(() => expect(mockListNotifications).toHaveBeenCalled());
  // Nothing opens on its own when there is nothing to open: "all caught up"
  // answers a press, it does not announce itself.
  expect(screen.queryByTestId("notification-empty")).toBeNull();

  fireEvent.press(bell);
  expect(screen.getByText("You're all caught up.")).toBeTruthy();

  // And the same bell folds it away, since the bubble carries no ×.
  fireEvent.press(bell);
  expect(screen.queryByTestId("notification-empty")).toBeNull();
});

test("with notifications off in Settings nothing pops open on its own", async () => {
  mockGetMe.mockResolvedValue({ settings: { notifications_enabled: false } });
  renderBell();

  const bell = await screen.findByLabelText("Notifications, 3 new");
  await waitFor(() => expect(mockGetMe).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryAllByLabelText("Close notification")).toHaveLength(0));
  fireEvent.press(bell);
  expect(screen.getAllByLabelText("Close notification")).toHaveLength(3);
});

test("stays off the lesson reader", async () => {
  mockPathname = "/learn/0d49788f-edf6-4f17-b5ff-e8a86ebcf6e1";
  renderBell();

  await waitFor(() => expect(mockListNotifications).toHaveBeenCalled());
  expect(screen.queryByLabelText(/Notifications/)).toBeNull();
});
