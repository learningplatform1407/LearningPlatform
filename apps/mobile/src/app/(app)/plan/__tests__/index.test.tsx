import type { LearningPlan } from "@lp/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import PlanScreen from "../index";

const mockGetActiveLearningPlan = jest.fn();
const mockListLearningPlans = jest.fn();
const mockSetPlanLessonDone = jest.fn();
const mockUpdateLearningPlan = jest.fn();
const mockAbandonLearningPlan = jest.fn();
const mockPush = jest.fn();
const mockGetPlanToday = jest.fn();
const mockStartQuizSession = jest.fn();

jest.mock("@/lib/api-client", () => ({
  getApiClient: () => ({
    getActiveLearningPlan: mockGetActiveLearningPlan,
    listLearningPlans: mockListLearningPlans,
    setPlanLessonDone: mockSetPlanLessonDone,
    updateLearningPlan: mockUpdateLearningPlan,
    abandonLearningPlan: mockAbandonLearningPlan,
    getPlanToday: mockGetPlanToday,
    startQuizSession: mockStartQuizSession,
  }),
}));

jest.mock("expo-router", () => ({
  router: { push: (...args: unknown[]) => mockPush(...args) },
}));

// A Wednesday.
const TODAY = "2026-10-14";

function lesson(id: string, title: string, done = false) {
  return {
    document_id: id,
    title,
    book_id: "b1",
    book_title: "Psychology",
    chapter_id: "s1",
    chapter_title: "Cognition",
    estimated_minutes: 20,
    done,
    done_source: done ? ("manual" as const) : null,
  };
}

function makePlan(overrides: Partial<LearningPlan> = {}): LearningPlan {
  return {
    id: "p1",
    name: null,
    books: [{ id: "b1", title: "Psychology" }],
    book_order: "parallel",
    chapter_ids: ["s1"],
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

function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <PlanScreen />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockGetActiveLearningPlan.mockReset();
  mockListLearningPlans.mockReset().mockResolvedValue([]);
  mockSetPlanLessonDone.mockReset();
  mockUpdateLearningPlan.mockReset();
  mockAbandonLearningPlan.mockReset();
  mockPush.mockReset();
  // Until a test says otherwise, today's list is still on its way.
  mockGetPlanToday.mockReset().mockReturnValue(new Promise(() => {}));
  mockStartQuizSession.mockReset();
});

function todayItem(over: Record<string, unknown>) {
  return {
    title: null,
    document_id: null,
    document_ids: [],
    count: 1,
    done: false,
    lesson: null,
    question_count: 0,
    answered_count: 0,
    ...over,
  };
}

const TODAY_LIST = {
  today: TODAY,
  plan_id: "p1",
  is_study_day: true,
  items: [
    todayItem({ kind: "daily_question", key: "daily_question", minutes: 2, done: true }),
    todayItem({
      kind: "flashcards",
      key: "flashcards:d1",
      title: "Attention",
      document_id: "d1",
      count: 12,
      minutes: 2,
    }),
    todayItem({
      kind: "repeat_questions",
      key: "repeat_questions",
      document_ids: ["d1", "d2"],
      count: 4,
      minutes: 6,
    }),
    todayItem({
      kind: "lesson",
      key: "lesson:d2",
      title: "Memory",
      document_id: "d2",
      minutes: 36,
      lesson: lesson("d2", "Memory"),
      question_count: 5,
      answered_count: 2,
    }),
  ],
};

test("today's checklist lists review first, then the lessons, with its time", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  mockGetPlanToday.mockResolvedValue(TODAY_LIST);
  renderScreen();

  expect(await screen.findByText("3 tasks · about 45 min")).toBeTruthy();
  expect(screen.getByLabelText("1 of 4 done")).toBeTruthy();
  expect(screen.getByText("12 flashcards · Attention")).toBeTruthy();
  expect(screen.getByText("Repeat 4 questions you got wrong")).toBeTruthy();
  expect(screen.getByText(/2 of 5 questions answered/)).toBeTruthy();
  // The week stays on top; the whole schedule waits behind a button.
  expect(screen.getByLabelText("Mon, Oct 12: done")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show the whole schedule" })).toBeTruthy();
  expect(screen.queryByText("Language")).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Show the whole schedule" }));
  expect(screen.getByText("Language")).toBeTruthy();
});

test("an item opens where it is done, and a quiz item starts its quiz", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  mockGetPlanToday.mockResolvedValue(TODAY_LIST);
  mockStartQuizSession.mockResolvedValue({ id: "s1" });
  renderScreen();

  fireEvent.press(await screen.findByRole("button", { name: "Continue" }));
  expect(mockPush).toHaveBeenLastCalledWith("/learn/d1?tab=flashcards");

  fireEvent.press(screen.getByRole("button", { name: "Repeat 4 questions you got wrong" }));
  await waitFor(() =>
    expect(mockStartQuizSession).toHaveBeenCalledWith({
      document_ids: ["d1", "d2"],
      question_count: 4,
      reveal_mode: "immediate",
      focus: "repeat",
      source: "plan_today",
    }),
  );
  await waitFor(() => expect(mockPush).toHaveBeenLastCalledWith("/exams"));
});

test("with no plan, it invites making one", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: null });
  renderScreen();

  expect(await screen.findByText("Plan your learning")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Create a plan" }));
  expect(mockPush).toHaveBeenCalledWith("/plan/new");
});

test("the active plan shows progress, today's lessons and the week", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  renderScreen();

  expect(await screen.findByText("Psychology")).toBeTruthy();
  expect(screen.getByText("On track")).toBeTruthy();
  expect(screen.getByText(/1 of 4 lessons/)).toBeTruthy();
  expect(
    screen.getAllByRole("checkbox", { name: "Mark Memory as studied" }).length,
  ).toBeGreaterThan(0);
  expect(screen.getByLabelText("Mon, Oct 12: done")).toBeTruthy();
  expect(screen.getByLabelText("Sat, Oct 17: rest day")).toBeTruthy();
});

test("ticking a lesson saves it and shows it done", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  mockSetPlanLessonDone.mockImplementation(() => new Promise(() => {}));
  renderScreen();

  const [tick] = await screen.findAllByRole("checkbox", { name: "Mark Memory as studied" });
  fireEvent.press(tick!);

  await waitFor(() => expect(mockSetPlanLessonDone).toHaveBeenCalledWith("p1", "d2", true));
  await waitFor(() => expect(screen.getByText(/2 of 4 lessons/)).toBeTruthy());
  expect(
    screen.getAllByRole("checkbox", { name: "Mark Memory as studied", checked: true }).length,
  ).toBeGreaterThan(0);
});

test("a busy plan offers to extend to the suggested date", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({
    today: TODAY,
    plan: makePlan({ schedule_status: "heavy", suggested_end_date: "2026-10-27" }),
  });
  mockUpdateLearningPlan.mockResolvedValue(makePlan({ end_date: "2026-10-27" }));
  renderScreen();

  fireEvent.press(await screen.findByRole("button", { name: "Extend to Oct 27" }));

  await waitFor(() =>
    expect(mockUpdateLearningPlan).toHaveBeenCalledWith("p1", { end_date: "2026-10-27" }),
  );
});

test("stopping the plan asks first", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: makePlan() });
  mockAbandonLearningPlan.mockResolvedValue({});
  renderScreen();

  fireEvent.press(await screen.findByRole("button", { name: "Stop this plan" }));
  expect(mockAbandonLearningPlan).not.toHaveBeenCalled();
  const buttons = screen.getAllByRole("button", { name: "Stop this plan" });
  fireEvent.press(buttons[buttons.length - 1]!);

  await waitFor(() => expect(mockAbandonLearningPlan).toHaveBeenCalledWith("p1"));
  expect(await screen.findByText("Plan your learning")).toBeTruthy();
});

test("a plan from several books is named by them all", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({
    today: TODAY,
    plan: makePlan({
      books: [
        { id: "b1", title: "Psychology" },
        { id: "b2", title: "Biology" },
      ],
    }),
  });
  renderScreen();

  expect(await screen.findByText("Psychology and Biology")).toBeTruthy();
});

test("history shows the last three plans, and the rest on request", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: null });
  mockListLearningPlans.mockResolvedValue(
    ["Art", "Biology", "Chemistry", "Drama", "Economics"].map((title, index) => ({
      id: `p${index}`,
      name: null,
      books: [{ id: `b${index}`, title }],
      start_date: "2026-09-01",
      end_date: "2026-09-14",
      status: "abandoned",
      lesson_count: 4,
      done_count: 1,
      created_at: "2026-09-01T09:00:00Z",
      finished_at: "2026-09-10T09:00:00Z",
    })),
  );
  renderScreen();

  expect(await screen.findByText("Chemistry")).toBeTruthy();
  expect(screen.queryByText("Drama")).toBeNull();

  fireEvent.press(screen.getByRole("button", { name: "Show all earlier plans (5)" }));
  expect(screen.getByText("Economics")).toBeTruthy();

  fireEvent.press(screen.getByRole("button", { name: "Show fewer" }));
  expect(screen.queryByText("Drama")).toBeNull();
});

test("a named plan goes by its name and can be renamed without moving lessons", async () => {
  mockGetActiveLearningPlan.mockResolvedValue({
    today: TODAY,
    plan: makePlan({ name: "Exam prep" }),
  });
  mockUpdateLearningPlan.mockResolvedValue(makePlan({ name: "Finals" }));
  renderScreen();

  expect(await screen.findByText("Exam prep")).toBeTruthy();
  // The name alone: the books aren't listed under it.
  expect(screen.queryByText(/^Psychology ·/)).toBeNull();

  fireEvent.press(screen.getByRole("button", { name: "Edit plan" }));
  fireEvent.changeText(screen.getByLabelText("Name (optional)"), "Finals");
  fireEvent.press(screen.getByRole("button", { name: "Save" }));

  await waitFor(() =>
    expect(mockUpdateLearningPlan).toHaveBeenCalledWith("p1", { name: "Finals" }),
  );
});
