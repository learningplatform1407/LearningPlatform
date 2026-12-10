import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import NewPlanScreen from "../new";

const mockGetQuestionBankTree = jest.fn();
const mockGetActiveLearningPlan = jest.fn();
const mockPreviewLearningPlan = jest.fn();
const mockCreateLearningPlan = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();

jest.mock("@/lib/api-client", () => ({
  getApiClient: () => ({
    getQuestionBankTree: mockGetQuestionBankTree,
    getActiveLearningPlan: mockGetActiveLearningPlan,
    previewLearningPlan: mockPreviewLearningPlan,
    createLearningPlan: mockCreateLearningPlan,
  }),
}));

jest.mock("expo-router", () => ({
  router: {
    push: jest.fn(),
    replace: (...args: unknown[]) => mockReplace(...args),
    back: () => mockBack(),
  },
}));

// A Monday.
const TODAY = "2026-10-12";

const counts = {
  question_count: 0,
  answered_count: 0,
  correct_count: 0,
  partial_count: 0,
  incorrect_count: 0,
  points_awarded: 0,
  points_possible: 0,
  eligible_lesson_count: 0,
  completed_lesson_count: 0,
};

function node(id: string, title: string, completed = false) {
  return {
    ...counts,
    id,
    title,
    eligible_lesson_count: completed ? 1 : 0,
    completed_lesson_count: completed ? 1 : 0,
  };
}

const TREE = {
  books: [
    {
      ...node("b1", "Psychology"),
      chapters: [
        {
          ...node("c1", "Foundations"),
          sub_chapters: [
            {
              ...node("s1", "Cognition"),
              lessons: [node("d1", "Memory", true), node("d2", "Attention")],
            },
            { ...node("s2", "Emotion"), lessons: [node("d3", "Stress")] },
          ],
        },
        {
          ...node("c2", "Development"),
          sub_chapters: [{ ...node("s3", "Childhood"), lessons: [node("d4", "Play")] }],
        },
      ],
    },
    {
      ...node("b2", "Biology"),
      chapters: [
        {
          ...node("c3", "Cells"),
          sub_chapters: [{ ...node("s4", "Membranes"), lessons: [node("d5", "Transport")] }],
        },
      ],
    },
  ],
  uncategorized_lessons: [],
};

const PREVIEW = {
  lesson_count: 2,
  skipped_passed_count: 1,
  total_minutes: 40,
  study_day_count: 10,
  daily_minutes: 20,
  finish_date: "2026-10-13",
  days: [
    {
      date: "2026-10-12",
      minutes: 20,
      lessons: [
        {
          document_id: "d2",
          title: "Attention",
          book_id: "b1",
          book_title: "Psychology",
          sub_chapter_id: "s1",
          sub_chapter_title: "Cognition",
          estimated_minutes: 20,
          done: false,
          done_source: null,
        },
      ],
    },
  ],
};

function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NewPlanScreen />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockGetQuestionBankTree.mockReset().mockResolvedValue(TREE);
  mockGetActiveLearningPlan.mockReset().mockResolvedValue({ today: TODAY, plan: null });
  mockPreviewLearningPlan.mockReset().mockResolvedValue(PREVIEW);
  mockCreateLearningPlan
    .mockReset()
    .mockResolvedValue({ id: "p1", today: TODAY, status: "active", days: [] });
  mockReplace.mockReset();
  mockBack.mockReset();
});

test("the wizard walks topic to days, previews, and creates the plan", async () => {
  renderScreen();

  fireEvent.press(await screen.findByRole("button", { name: /Psychology/ }));
  fireEvent.press(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("Step 2 of 5")).toBeTruthy();
  fireEvent.press(screen.getByRole("checkbox", { name: "Foundations" }));
  fireEvent.press(screen.getByRole("button", { name: "Next" }));

  // The chosen chapter's sub-chapters start ticked.
  expect(screen.getByRole("checkbox", { name: "Cognition", checked: true })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "Emotion", checked: true })).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Childhood" })).toBeNull();
  expect(screen.getByText("1 passed")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Next" }));

  fireEvent.press(screen.getByRole("button", { name: "4 weeks" }));
  expect(screen.getByText("Ends on Sun, Nov 8")).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Next" }));

  fireEvent.press(screen.getByRole("button", { name: "3 days a week" }));
  fireEvent.press(screen.getByRole("button", { name: "Next" }));

  expect(await screen.findByText(/^Attention/)).toBeTruthy();
  await waitFor(() =>
    expect(mockPreviewLearningPlan).toHaveBeenLastCalledWith({
      book_ids: ["b1"],
      book_order: "parallel",
      sub_chapter_ids: ["s1", "s2"],
      start_date: TODAY,
      end_date: "2026-11-08",
      weekdays: [0, 2, 4],
      skip_passed: true,
    }),
  );
  expect(screen.getByText("2 lessons · 10 study days · about 20 min a day")).toBeTruthy();
  fireEvent.changeText(screen.getByLabelText("Name (optional)"), "  Exam prep ");

  fireEvent.press(screen.getByRole("button", { name: "Create plan" }));

  await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/plan"));
  expect(mockCreateLearningPlan).toHaveBeenCalledWith(
    expect.objectContaining({ book_ids: ["b1"], name: "Exam prep", replace: false }),
  );
});

test("a custom end date steps a day at a time", async () => {
  renderScreen();

  fireEvent.press(await screen.findByRole("button", { name: /Psychology/ }));
  fireEvent.press(screen.getByRole("button", { name: "Next" }));
  fireEvent.press(screen.getByRole("checkbox", { name: "Foundations" }));
  fireEvent.press(screen.getByRole("button", { name: "Next" }));
  fireEvent.press(screen.getByRole("button", { name: "Next" }));

  fireEvent.press(screen.getByRole("button", { name: "Pick an end date" }));
  fireEvent.press(screen.getByRole("button", { name: "A day later" }));

  // Two weeks from Monday ends Sunday the 25th; a day later is the 26th.
  expect(screen.getByText("Ends on Mon, Oct 26")).toBeTruthy();
});

test("several books can share a plan, one after another in the order picked", async () => {
  renderScreen();

  fireEvent.press(await screen.findByRole("button", { name: /Biology/ }));
  fireEvent.press(screen.getByRole("button", { name: /Psychology/ }));
  fireEvent.press(screen.getByRole("button", { name: "One after another" }));
  expect(screen.getByRole("button", { name: "Biology, number 1", selected: true })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Psychology, number 2" })).toBeTruthy();
  fireEvent.press(screen.getByRole("button", { name: "Next" }));

  // Every book needs a chapter before going on.
  fireEvent.press(screen.getByRole("checkbox", { name: "Foundations" }));
  expect(screen.getByText("Choose at least one chapter from every book.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Next", disabled: true })).toBeTruthy();
  fireEvent.press(screen.getByRole("checkbox", { name: "Cells" }));
  fireEvent.press(screen.getByRole("button", { name: "Next" }));

  expect(screen.getByText("Biology · Cells")).toBeTruthy();
  await waitFor(() =>
    expect(mockPreviewLearningPlan).toHaveBeenLastCalledWith(
      expect.objectContaining({
        book_ids: ["b2", "b1"],
        book_order: "sequential",
        sub_chapter_ids: ["s4", "s1", "s2"],
      }),
    ),
  );
});
