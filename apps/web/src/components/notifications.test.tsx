import type { AppNotification } from "@lp/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

import { DailyQuestionProvider } from "@/components/daily-question-overlay";
import { NotificationBell } from "@/components/notifications";

const listNotifications = vi.fn();
const dismissNotification = vi.fn();
const dismissAllNotifications = vi.fn();
const getDailyQuestion = vi.fn();
const getMe = vi.fn();
const push = vi.fn();
let pathname = "/learn";

vi.mock("@/lib/api-client.browser", () => ({
  getBrowserApiClient: () => ({
    listNotifications,
    dismissNotification,
    dismissAllNotifications,
    getDailyQuestion,
    getMe,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => pathname,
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
    created_at: "2026-10-13T11:00:00Z",
    actor: { id: "u1", display_name: "Bea", avatar_url: null },
  }),
  notification({
    id: "n2",
    kind: "announcement",
    created_at: "2026-10-13T10:00:00Z",
    post_id: "p1",
    post_title: "Exams next week",
  }),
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
  pathname = "/learn";
  listNotifications.mockReset().mockResolvedValue(NEWEST_FIRST);
  dismissNotification.mockReset().mockResolvedValue(undefined);
  dismissAllNotifications.mockReset().mockResolvedValue(undefined);
  getDailyQuestion.mockReset().mockResolvedValue({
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
  getMe.mockReset().mockResolvedValue({ settings: { notifications_enabled: true } });
  push.mockReset();
});

test("the bell counts what's open and stacks it newest first", async () => {
  renderBell();

  const bell = await screen.findByRole("button", { name: "Notifications, 3 new" });
  expect(bell).toHaveAttribute("aria-expanded", "true");
  const bubbles = within(screen.getByRole("list", { name: "Notifications" })).getAllByRole(
    "status",
  );
  expect(bubbles.map((bubble) => bubble.textContent)).toEqual([
    expect.stringContaining("Bea started following you"),
    expect.stringContaining("New announcement: Exams next week"),
    expect.stringContaining("Question of the day available"),
  ]);
});

test("a bubble's text is plain; its action is the button", async () => {
  const user = userEvent.setup();
  renderBell();

  await screen.findByText("Question of the day available");
  expect(screen.queryByRole("button", { name: /Question of the day available/ })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Answer it" }));

  expect(await screen.findByRole("dialog")).toHaveAccessibleName("Question of the day");
  expect(dismissNotification).toHaveBeenCalledWith("n1");
  expect(screen.queryByText("Question of the day available")).toBeNull();
});

test("an action leads to its page and closes the notification", async () => {
  const user = userEvent.setup();
  renderBell();

  await user.click(await screen.findByRole("button", { name: "View profile" }));

  expect(push).toHaveBeenCalledWith("/profile/u1");
  expect(dismissNotification).toHaveBeenCalledWith("n3");
});

test("each one closes on its own, or all at once", async () => {
  const user = userEvent.setup();
  renderBell();

  const [first] = await screen.findAllByRole("button", { name: "Close notification" });
  await user.click(first!);
  expect(dismissNotification).toHaveBeenCalledWith("n3");
  expect(screen.queryByText("Bea started following you")).toBeNull();
  expect(screen.getAllByRole("status")).toHaveLength(2);

  await user.click(screen.getByRole("button", { name: "Clear all" }));
  await waitFor(() => expect(dismissAllNotifications).toHaveBeenCalled());
  expect(screen.queryAllByRole("status")).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Notifications" })).toBeInTheDocument();
});

test("the bell folds the stack away and back", async () => {
  const user = userEvent.setup();
  renderBell();

  const bell = await screen.findByRole("button", { name: "Notifications, 3 new" });
  await user.click(bell);
  expect(screen.queryAllByRole("status")).toHaveLength(0);
  await user.click(bell);
  expect(screen.getAllByRole("status")).toHaveLength(3);
});

test("an empty bell says so, but only when asked", async () => {
  listNotifications.mockResolvedValue([]);
  const user = userEvent.setup();
  renderBell();

  const bell = await screen.findByRole("button", { name: "Notifications" });
  await waitFor(() => expect(listNotifications).toHaveBeenCalled());
  // Nothing opens on its own when there is nothing to open: "all caught up"
  // answers a click, it does not announce itself.
  expect(screen.queryByText("You're all caught up.")).toBeNull();

  await user.click(bell);
  expect(screen.getByText("You're all caught up.")).toBeTruthy();

  // And the same bell folds it away, since the bubble carries no ×.
  await user.click(bell);
  expect(screen.queryByText("You're all caught up.")).toBeNull();
});

test("with notifications off in Settings nothing pops open on its own", async () => {
  getMe.mockResolvedValue({ settings: { notifications_enabled: false } });
  const user = userEvent.setup();
  renderBell();

  const bell = await screen.findByRole("button", { name: "Notifications, 3 new" });
  await waitFor(() => expect(bell).toHaveAttribute("aria-expanded", "false"));
  await user.click(bell);
  expect(screen.getAllByRole("status")).toHaveLength(3);
});

test("stays off the lesson reader", async () => {
  pathname = "/learn/0d49788f-edf6-4f17-b5ff-e8a86ebcf6e1";
  renderBell();

  await waitFor(() => expect(listNotifications).toHaveBeenCalled());
  expect(screen.queryByRole("button", { name: /Notifications/ })).toBeNull();
});
