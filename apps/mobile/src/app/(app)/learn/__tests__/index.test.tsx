import type { DailyQuestion, DailyQuestionCalendar } from "@lp/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { router } from "expo-router";

import { DailyQuestionProvider } from "@/lib/daily-question-overlay";

import LearnScreen from "../index";

const mockListRecentLessons = jest.fn();
const mockGetDailyQuestion = jest.fn();
const mockGetDailyQuestionCalendar = jest.fn();
const mockGetDailyQuestionForDate = jest.fn();
const mockAnswerDailyQuestion = jest.fn();

const mockGetActiveLearningPlan = jest.fn();
const mockSetPlanLessonDone = jest.fn();

jest.mock("@/lib/api-client", () => ({
  getApiClient: () => ({
    listRecentLessons: mockListRecentLessons,
    getDailyQuestion: mockGetDailyQuestion,
    getDailyQuestionCalendar: mockGetDailyQuestionCalendar,
    getDailyQuestionForDate: mockGetDailyQuestionForDate,
    answerDailyQuestion: mockAnswerDailyQuestion,
    getActiveLearningPlan: mockGetActiveLearningPlan,
    setPlanLessonDone: mockSetPlanLessonDone,
  }),
}));

jest.mock("expo-router", () => ({ router: { push: jest.fn() }, usePathname: () => "/learn" }));

// Every date here comes from this, never from the clock — the same rule the
// components follow, so the suite stays green on any day.
const TODAY = "2026-10-13";

const QUESTION = {
  id: "q1",
  prompt: "Which of these are prime?",
  kind: "multi" as const,
  difficulty: "easy" as const,
  points_possible: 2,
  options: [
    { id: "o1", text: "2" },
    { id: "o2", text: "4" },
  ],
};

function emptyBank(): DailyQuestion {
  return { for_date: TODAY, server_today: TODAY, answerable: false, question: null, attempt: null };
}

function unanswered(): DailyQuestion {
  return {
    for_date: TODAY,
    server_today: TODAY,
    answerable: true,
    question: QUESTION,
    attempt: null,
  };
}

function answered(): DailyQuestion {
  return {
    for_date: TODAY,
    server_today: TODAY,
    answerable: false,
    question: QUESTION,
    attempt: {
      prompt: QUESTION.prompt,
      kind: QUESTION.kind,
      outcome: "correct",
      points_awarded: 2,
      points_possible: 2,
      explanation: "Only 2 is prime here.",
      options: [
        {
          id: "o1",
          text: "2",
          selected: true,
          in_key: true,
          classified_correctly: true,
          rationale: "Divisible only by 1 and itself.",
        },
        {
          id: "o2",
          text: "4",
          selected: false,
          in_key: false,
          classified_correctly: true,
          rationale: null,
        },
      ],
    },
  };
}

function calendar(days: DailyQuestionCalendar["days"] = []): DailyQuestionCalendar {
  return { server_today: TODAY, days };
}

function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <DailyQuestionProvider>
        <LearnScreen />
      </DailyQuestionProvider>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  mockListRecentLessons.mockReset();
  mockGetDailyQuestion.mockReset();
  mockGetDailyQuestionCalendar.mockReset();
  mockGetDailyQuestionForDate.mockReset();
  mockAnswerDailyQuestion.mockReset();
  mockGetActiveLearningPlan.mockReset().mockResolvedValue({ today: TODAY, plan: null });
  mockSetPlanLessonDone.mockReset();
  (router.push as jest.Mock).mockReset();
  // An empty bank by default: the quietest state, for tests that don't care
  // about the question of the day.
  mockGetDailyQuestion.mockResolvedValue(emptyBank());
  mockGetDailyQuestionCalendar.mockResolvedValue(calendar());
});

test("shows Library, Question Bank, Flashcards, and Notebook when nothing has been viewed yet", async () => {
  mockListRecentLessons.mockResolvedValue([]);

  renderScreen();

  expect(await screen.findByText("Library")).toBeTruthy();
  expect(screen.getByText("Question Bank")).toBeTruthy();
  expect(screen.getByText("Flashcards")).toBeTruthy();
  expect(screen.getByText("Notebook")).toBeTruthy();
  expect(screen.queryByText("Continue where you left off")).toBeNull();
  expect(screen.queryByText("Recently opened")).toBeNull();
});

test("navigates to Library, Question Bank, Flashcards, and Notebook", async () => {
  mockListRecentLessons.mockResolvedValue([]);

  renderScreen();
  await screen.findByText("Library");

  fireEvent.press(screen.getByText("Library"));
  expect(router.push).toHaveBeenCalledWith("/learn/library");

  fireEvent.press(screen.getByText("Question Bank"));
  expect(router.push).toHaveBeenCalledWith("/question-bank");

  fireEvent.press(screen.getByText("Flashcards"));
  expect(router.push).toHaveBeenCalledWith("/learn/flashcards");

  fireEvent.press(screen.getByText("Notebook"));
  expect(router.push).toHaveBeenCalledWith("/learn/notebook");
});

test("shows the most recent lesson as Continue where you left off and navigates on press", async () => {
  mockListRecentLessons.mockResolvedValue([
    {
      id: "d1",
      title: "Latest lesson",
      created_at: "2026-01-01",
      status: "ready",
      last_viewed_at: "2026-09-08T12:00:00Z",
    },
  ]);

  renderScreen();

  expect(await screen.findByText("Continue where you left off")).toBeTruthy();
  fireEvent.press(screen.getByText("Latest lesson"));
  expect(router.push).toHaveBeenCalledWith("/learn/d1");
});

test("shows the rest as Recently opened, excluding the Continue lesson", async () => {
  mockListRecentLessons.mockResolvedValue([
    {
      id: "d1",
      title: "Most recent",
      created_at: "2026-01-01",
      status: "ready",
      last_viewed_at: "2026-09-08T12:00:00Z",
    },
    {
      id: "d2",
      title: "Second most recent",
      created_at: "2026-01-01",
      status: "ready",
      last_viewed_at: "2026-09-08T11:00:00Z",
    },
  ]);

  renderScreen();

  await screen.findByText("Continue where you left off");
  expect(screen.getByText("Recently opened")).toBeTruthy();
  expect(screen.getByText("Second most recent")).toBeTruthy();
  expect(screen.getAllByText("Most recent")).toHaveLength(1);
});

test("the hub card opens today's question", async () => {
  mockListRecentLessons.mockResolvedValue([]);
  mockGetDailyQuestion.mockResolvedValue(unanswered());

  renderScreen();

  await screen.findByText("Answer today's question.");
  expect(screen.queryByText("Check answer")).toBeNull();

  fireEvent.press(screen.getByText("Question of the day"));

  expect(await screen.findByText("Check answer")).toBeTruthy();
});

test("shows a day that was already answered", async () => {
  mockListRecentLessons.mockResolvedValue([]);
  mockGetDailyQuestion.mockResolvedValue(answered());

  renderScreen();

  expect(await screen.findByText("Answered correctly, 2/2 points.")).toBeTruthy();
  expect(screen.queryByLabelText("Close")).toBeNull();
});

test("stays quiet when the bank holds no question", async () => {
  mockListRecentLessons.mockResolvedValue([]);

  renderScreen();

  expect(await screen.findByText("No question today.")).toBeTruthy();
  expect(screen.queryByLabelText("Close")).toBeNull();
});

test("a past day that was not answered shows the question with no way to answer", async () => {
  mockListRecentLessons.mockResolvedValue([]);
  mockGetDailyQuestionCalendar.mockResolvedValue(
    calendar([{ for_date: "2026-10-09", answered: false, outcome: null }]),
  );
  mockGetDailyQuestionForDate.mockResolvedValue({
    for_date: "2026-10-09",
    server_today: TODAY,
    answerable: false,
    question: QUESTION,
    attempt: null,
  } satisfies DailyQuestion);

  renderScreen();
  fireEvent.press(await screen.findByText("Question of the day"));

  fireEvent.press(await screen.findByLabelText("Friday, October 9, 2026: not answered"));

  expect(await screen.findByText("Which of these are prime?")).toBeTruthy();
  expect(screen.getByText("This day has closed, so it can no longer be answered.")).toBeTruthy();
  expect(screen.queryByText("Check answer")).toBeNull();
  // No key, either: the server sends none for a day they did not answer.
  expect(screen.queryByText(" (correct answer)")).toBeNull();
});

test("answering keeps the sheet open, showing the score and reasoning", async () => {
  mockListRecentLessons.mockResolvedValue([]);
  // The second read is what the invalidation refetches: answered, and so no
  // longer answerable. The sheet must survive that, or the score the learner
  // just earned flashes past them.
  mockGetDailyQuestion.mockResolvedValueOnce(unanswered()).mockResolvedValue(answered());
  mockAnswerDailyQuestion.mockResolvedValue(answered());

  renderScreen();
  fireEvent.press(await screen.findByText("Question of the day"));
  await screen.findByText("Which of these are prime?");

  // By role, not by text: the calendar grid above also contains a cell
  // reading "2" (the second of the month).
  fireEvent.press(screen.getByRole("checkbox", { name: "2" }));
  fireEvent.press(screen.getByText("Check answer"));

  // No date is sent: the server decides which day an answer belongs to, so a
  // form left open across midnight cannot post yesterday.
  await waitFor(() => expect(mockAnswerDailyQuestion).toHaveBeenCalledWith("q1", ["o1"]));
  expect(await screen.findByText("Answers · correct — 2/2 points")).toBeTruthy();
  expect(screen.getByText("True. Divisible only by 1 and itself.")).toBeTruthy();
});

test("asks for every day the grid renders, not just the month", async () => {
  mockListRecentLessons.mockResolvedValue([]);
  mockGetDailyQuestion.mockResolvedValue(unanswered());

  renderScreen();
  fireEvent.press(await screen.findByText("Question of the day"));
  await screen.findByText("Check answer");

  // Six weeks, so October's grid also shows 28–30 September and early
  // November. Fetching only 1–31 October left those cells matching no row.
  await waitFor(() =>
    expect(mockGetDailyQuestionCalendar).toHaveBeenCalledWith({
      start: "2026-09-28",
      end: "2026-11-08",
    }),
  );
});

test("a padding day from a neighbouring month is pressable like any other", async () => {
  mockListRecentLessons.mockResolvedValue([]);
  mockGetDailyQuestionCalendar.mockResolvedValue(
    calendar([{ for_date: "2026-09-29", answered: true, outcome: "correct" }]),
  );
  mockGetDailyQuestionForDate.mockResolvedValue({
    ...answered(),
    for_date: "2026-09-29",
  } satisfies DailyQuestion);

  renderScreen();
  fireEvent.press(await screen.findByText("Question of the day"));

  fireEvent.press(await screen.findByLabelText("Tuesday, September 29, 2026: Answered correctly"));

  await waitFor(() => expect(mockGetDailyQuestionForDate).toHaveBeenCalledWith("2026-09-29"));
  expect(await screen.findByText("Answers · correct — 2/2 points")).toBeTruthy();
});

test("a day the calendar has no row for is not pressable", async () => {
  mockListRecentLessons.mockResolvedValue([]);
  mockGetDailyQuestion.mockResolvedValue(unanswered());

  renderScreen();
  fireEvent.press(await screen.findByText("Question of the day"));
  await screen.findByText("Check answer");

  // Days are drawn on demand and never backfilled, so a past date with no row
  // never had a question — asking for it would 404.
  expect(screen.queryByLabelText("Friday, October 9, 2026: not answered")).toBeNull();
  // Today is always pressable, because pressing it is what draws it.
  expect(screen.getByLabelText("Today, Tuesday, October 13, 2026: not answered")).toBeTruthy();
});

test("today's plan lists the day's lessons, each with a tick", async () => {
  mockListRecentLessons.mockResolvedValue([]);
  mockGetDailyQuestion.mockResolvedValue({
    for_date: TODAY,
    server_today: TODAY,
    answerable: false,
    question: null,
    attempt: null,
  });
  mockGetActiveLearningPlan.mockResolvedValue({
    today: TODAY,
    plan: {
      id: "p1",
      name: null,
      books: [{ id: "b1", title: "Psychology" }],
      today: TODAY,
      weekdays: [0, 1, 2, 3, 4],
      done_count: 0,
      days: [
        {
          date: TODAY,
          minutes: 25,
          lessons: [
            {
              document_id: "d1",
              title: "Memory",
              book_id: "b1",
              book_title: "Psychology",
              sub_chapter_id: "s1",
              sub_chapter_title: "Cognition",
              estimated_minutes: 25,
              done: false,
              done_source: null,
            },
          ],
        },
      ],
    },
  });
  mockSetPlanLessonDone.mockImplementation(() => new Promise(() => {}));
  renderScreen();

  expect(await screen.findByText("Today's plan · Psychology")).toBeTruthy();
  fireEvent.press(screen.getByRole("checkbox", { name: "Mark Memory as studied" }));

  await waitFor(() => expect(mockSetPlanLessonDone).toHaveBeenCalledWith("p1", "d1", true));
});

test("without a plan the hub shows no plan card", async () => {
  mockListRecentLessons.mockResolvedValue([]);
  mockGetDailyQuestion.mockResolvedValue({
    for_date: TODAY,
    server_today: TODAY,
    answerable: false,
    question: null,
    attempt: null,
  });
  renderScreen();

  await waitFor(() => expect(mockGetActiveLearningPlan).toHaveBeenCalled());
  expect(screen.queryByText(/Today's plan/)).toBeNull();
});
