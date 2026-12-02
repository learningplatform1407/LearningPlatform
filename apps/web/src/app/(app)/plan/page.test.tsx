import type { LearningPlan } from "@lp/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

import { I18nProvider } from "@/lib/i18n";

import PlanPage from "./page";

const getActiveLearningPlan = vi.fn();
const listLearningPlans = vi.fn();
const setPlanLessonDone = vi.fn();
const updateLearningPlan = vi.fn();
const abandonLearningPlan = vi.fn();

vi.mock("@/lib/api-client.browser", () => ({
  getBrowserApiClient: () => ({
    getActiveLearningPlan,
    listLearningPlans,
    setPlanLessonDone,
    updateLearningPlan,
    abandonLearningPlan,
  }),
}));

// A Wednesday.
const TODAY = "2026-10-14";

function lesson(id: string, title: string, done = false) {
  return {
    document_id: id,
    title,
    sub_chapter_id: "s1",
    sub_chapter_title: "Cognition",
    estimated_minutes: 20,
    done,
    done_source: done ? ("manual" as const) : null,
  };
}

function makePlan(overrides: Partial<LearningPlan> = {}): LearningPlan {
  return {
    id: "p1",
    book_id: "b1",
    book_title: "Psychology",
    sub_chapter_ids: ["s1"],
    start_date: "2026-10-12",
    end_date: "2026-10-23",
    weekdays: [0, 1, 2, 3, 4],
    skip_passed: true,
    status: "active",
    schedule_status: "on_track",
    replanned_lessons: 0,
    suggested_end_date: null,
    today: TODAY,
    lesson_count: 4,
    done_count: 1,
    total_minutes: 80,
    remaining_minutes: 60,
    created_at: "2026-10-12T09:00:00Z",
    finished_at: null,
    days: [
      { date: "2026-10-12", minutes: 20, lessons: [lesson("d1", "Attention", true)] },
      { date: TODAY, minutes: 40, lessons: [lesson("d2", "Memory"), lesson("d3", "Learning")] },
      { date: "2026-10-16", minutes: 20, lessons: [lesson("d4", "Language")] },
    ],
    ...overrides,
  };
}

function renderPage(language: "en" | "ro" = "en") {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLanguage={language}>
        <PlanPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getActiveLearningPlan.mockReset();
  listLearningPlans.mockReset().mockResolvedValue([]);
  setPlanLessonDone.mockReset();
  updateLearningPlan.mockReset();
  abandonLearningPlan.mockReset();
});

test("with no plan, it invites making one", async () => {
  getActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: null });
  renderPage();

  expect(await screen.findByRole("heading", { name: "Plan your learning" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Create a plan" })).toHaveAttribute("href", "/plan/new");
});

test("a plan just completed is celebrated, with a way to start another", async () => {
  getActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: null });
  listLearningPlans.mockResolvedValue([
    {
      id: "p0",
      book_id: "b1",
      book_title: "Psychology",
      start_date: "2026-09-01",
      end_date: "2026-09-14",
      status: "completed",
      lesson_count: 12,
      done_count: 12,
      created_at: "2026-09-01T09:00:00Z",
      finished_at: "2026-09-13T09:00:00Z",
    },
  ]);
  renderPage();

  expect(await screen.findByText("You finished Psychology: 12 lessons.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Start another plan" })).toBeInTheDocument();
  expect(screen.getByText("Completed")).toBeInTheDocument();
});

test("the active plan shows its progress, today's lessons and the week", async () => {
  getActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  renderPage();

  expect(await screen.findByRole("heading", { name: "Psychology" })).toBeInTheDocument();
  expect(screen.getByText("On track")).toBeInTheDocument();
  expect(screen.getByText(/1 of 4 lessons/)).toBeInTheDocument();
  expect(screen.getByText(/about 1 h left/)).toBeInTheDocument();

  const today = screen.getByRole("region", { name: /Today/ });
  expect(within(today).getByRole("link", { name: "Memory" })).toHaveAttribute("href", "/learn/d2");
  expect(within(today).getByRole("link", { name: "Learning" })).toBeInTheDocument();

  const week = screen.getByRole("list", { name: "This week" });
  expect(within(week).getByLabelText("Mon, Oct 12: done")).toBeInTheDocument();
  expect(within(week).getByLabelText("Wed, Oct 14: lessons planned")).toHaveAttribute(
    "aria-current",
    "date",
  );
  expect(within(week).getByLabelText("Thu, Oct 15: nothing planned")).toBeInTheDocument();
  expect(within(week).getByLabelText("Sat, Oct 17: rest day")).toBeInTheDocument();
});

test("ticking a lesson saves it and shows it done", async () => {
  getActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  setPlanLessonDone.mockImplementation(() => new Promise(() => {}));
  const user = userEvent.setup();
  renderPage();

  const today = await screen.findByRole("region", { name: /Today/ });
  await user.click(within(today).getByRole("checkbox", { name: "Mark Memory as studied" }));

  expect(setPlanLessonDone).toHaveBeenCalledWith("p1", "d2", true);
  expect(within(today).getByRole("checkbox", { name: "Mark Memory as studied" })).toBeChecked();
  expect(screen.getByText(/2 of 4 lessons/)).toBeInTheDocument();
});

test("a busy plan offers to extend, and extending saves the suggested date", async () => {
  getActiveLearningPlan.mockResolvedValue({
    today: TODAY,
    plan: makePlan({ schedule_status: "heavy", suggested_end_date: "2026-10-27" }),
  });
  updateLearningPlan.mockResolvedValue(makePlan({ end_date: "2026-10-27" }));
  const user = userEvent.setup();
  renderPage();

  expect(await screen.findByText(/The days left hold more than you planned/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Extend to Oct 27" }));

  expect(updateLearningPlan).toHaveBeenCalledWith("p1", { end_date: "2026-10-27" });
});

test("lessons moved after missed days get a note", async () => {
  getActiveLearningPlan.mockResolvedValue({
    today: TODAY,
    plan: makePlan({ schedule_status: "replanned", replanned_lessons: 2 }),
  });
  renderPage();

  expect(
    await screen.findByText("2 unfinished lessons were moved to the days ahead."),
  ).toBeInTheDocument();
});

test("stopping the plan asks first, then moves it to history", async () => {
  getActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  abandonLearningPlan.mockResolvedValue({});
  const user = userEvent.setup();
  renderPage();

  await user.click(await screen.findByRole("button", { name: "Stop this plan" }));
  const dialog = screen.getByRole("dialog", { name: "Stop this plan?" });
  await user.click(within(dialog).getByRole("button", { name: "Stop this plan" }));

  expect(abandonLearningPlan).toHaveBeenCalledWith("p1");
  expect(await screen.findByRole("heading", { name: "Plan your learning" })).toBeInTheDocument();
});

test("editing spreads the plan over the new days", async () => {
  getActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  updateLearningPlan.mockResolvedValue(makePlan({ weekdays: [0, 2, 4] }));
  const user = userEvent.setup();
  renderPage();

  await user.click(await screen.findByRole("button", { name: "Edit plan" }));
  const dialog = screen.getByRole("dialog", { name: "Edit your plan" });
  await user.click(within(dialog).getByRole("button", { name: "Tue" }));
  await user.click(within(dialog).getByRole("button", { name: "Thu" }));
  await user.click(within(dialog).getByRole("button", { name: "Save" }));

  await waitFor(() =>
    expect(updateLearningPlan).toHaveBeenCalledWith("p1", {
      end_date: "2026-10-23",
      weekdays: [0, 2, 4],
    }),
  );
});

test("in Romanian", async () => {
  getActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  renderPage("ro");

  expect(await screen.findByText("În grafic")).toBeInTheDocument();
  expect(screen.getByText(/1 din 4 lecții/)).toBeInTheDocument();
});
