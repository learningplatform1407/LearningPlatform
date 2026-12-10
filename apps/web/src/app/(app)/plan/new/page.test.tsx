import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";

import NewPlanPage from "./page";

const getQuestionBankTree = vi.fn();
const getActiveLearningPlan = vi.fn();
const previewLearningPlan = vi.fn();
const createLearningPlan = vi.fn();
const push = vi.fn();

vi.mock("@/lib/api-client.browser", () => ({
  getBrowserApiClient: () => ({
    getQuestionBankTree,
    getActiveLearningPlan,
    previewLearningPlan,
    createLearningPlan,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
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
    {
      date: "2026-10-13",
      minutes: 20,
      lessons: [
        {
          document_id: "d3",
          title: "Stress",
          book_id: "b1",
          book_title: "Psychology",
          sub_chapter_id: "s2",
          sub_chapter_title: "Emotion",
          estimated_minutes: 20,
          done: false,
          done_source: null,
        },
      ],
    },
  ],
};

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NewPlanPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getQuestionBankTree.mockReset().mockResolvedValue(TREE);
  getActiveLearningPlan.mockReset().mockResolvedValue({ today: TODAY, plan: null });
  previewLearningPlan.mockReset().mockResolvedValue(PREVIEW);
  createLearningPlan
    .mockReset()
    .mockImplementation((body) =>
      Promise.resolve({ ...PREVIEW, id: "p1", today: TODAY, status: "active", body }),
    );
  push.mockReset();
});

async function throughToPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /Psychology/ }));
  await user.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("Step 2 of 5")).toBeInTheDocument();
  await user.click(screen.getByRole("checkbox", { name: /Foundations/ }));
  await user.click(screen.getByRole("button", { name: "Next" }));
  // The chosen chapter's sub-chapters start ticked; the other chapter's aren't offered.
  expect(screen.getByRole("checkbox", { name: /Cognition/ })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: /Emotion/ })).toBeChecked();
  expect(screen.queryByRole("checkbox", { name: /Childhood/ })).not.toBeInTheDocument();
  expect(screen.getByText("1 passed")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(screen.getByRole("button", { name: "4 weeks" }));
  expect(screen.getByText("Ends on Nov 8")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(screen.getByRole("button", { name: "3 days a week" }));
  await user.click(screen.getByRole("button", { name: "Next" }));
}

test("the wizard walks topic to days, previews, and creates the plan", async () => {
  const user = userEvent.setup();
  renderPage();

  await throughToPreview(user);

  expect(await screen.findByRole("heading", { name: "Your plan" })).toBeInTheDocument();
  expect(await screen.findByText("Attention")).toBeInTheDocument();
  await waitFor(() =>
    expect(previewLearningPlan).toHaveBeenLastCalledWith({
      book_ids: ["b1"],
      book_order: "parallel",
      sub_chapter_ids: ["s1", "s2"],
      start_date: TODAY,
      end_date: "2026-11-08",
      weekdays: [0, 2, 4],
      skip_passed: true,
    }),
  );
  expect(screen.getByText("2 lessons · 10 study days · about 20 min a day")).toBeInTheDocument();
  expect(screen.getByText(/finish on Oct 13, 8 study days early/)).toBeInTheDocument();
  await user.type(screen.getByRole("textbox", { name: /Name/ }), "  Exam prep ");

  await user.click(screen.getByRole("button", { name: "Create plan" }));

  await waitFor(() => expect(push).toHaveBeenCalledWith("/plan"));
  expect(createLearningPlan).toHaveBeenCalledWith(
    expect.objectContaining({ book_ids: ["b1"], name: "Exam prep", replace: false }),
  );
});

test("with a plan already active, creating asks to replace it", async () => {
  getActiveLearningPlan.mockResolvedValue({ today: TODAY, plan: { id: "old" } });
  const user = userEvent.setup();
  renderPage();

  await throughToPreview(user);
  await screen.findByText("Attention");
  await user.click(screen.getByRole("button", { name: "Create plan" }));

  const dialog = screen.getByRole("dialog", { name: "Replace your current plan?" });
  expect(createLearningPlan).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole("button", { name: "Replace it" }));

  await waitFor(() =>
    expect(createLearningPlan).toHaveBeenCalledWith(expect.objectContaining({ replace: true })),
  );
});

test("a choice that can't make a plan says why", async () => {
  previewLearningPlan.mockRejectedValue(
    Object.assign(new Error("API request failed with status 422"), {
      body: { code: "no_lessons", message: "There are no lessons left" },
    }),
  );
  const user = userEvent.setup();
  renderPage();

  await user.click(await screen.findByRole("button", { name: /Psychology/ }));
  await user.click(screen.getByRole("button", { name: "Next" }));
  await user.click(screen.getByRole("checkbox", { name: /Foundations/ }));
  await user.click(screen.getByRole("button", { name: "Next" }));

  expect(
    await screen.findByText(
      "Every lesson you picked is already passed. Pick more, or include passed ones.",
    ),
  ).toBeInTheDocument();
});

test("several books can share a plan, one after another in the order picked", async () => {
  const user = userEvent.setup();
  renderPage();

  await user.click(await screen.findByRole("button", { name: /Biology/ }));
  await user.click(screen.getByRole("button", { name: /Psychology/ }));
  await user.click(screen.getByRole("button", { name: "One after another" }));
  expect(screen.getByRole("button", { name: "Biology, number 1" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByRole("button", { name: "Psychology, number 2" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Next" }));

  // Every book needs a chapter before going on.
  await user.click(screen.getByRole("checkbox", { name: /Foundations/ }));
  expect(screen.getByText("Choose at least one chapter from every book.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  await user.click(screen.getByRole("checkbox", { name: /Cells/ }));
  await user.click(screen.getByRole("button", { name: "Next" }));

  expect(screen.getByRole("heading", { name: "Biology · Cells" })).toBeInTheDocument();
  await waitFor(() =>
    expect(previewLearningPlan).toHaveBeenLastCalledWith(
      expect.objectContaining({
        book_ids: ["b2", "b1"],
        book_order: "sequential",
        sub_chapter_ids: ["s4", "s1", "s2"],
      }),
    ),
  );
});
