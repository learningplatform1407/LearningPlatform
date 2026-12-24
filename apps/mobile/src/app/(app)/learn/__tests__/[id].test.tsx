import { lightColors } from "@lp/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { Dimensions, StyleSheet } from "react-native";
import { router } from "expo-router";

import LectureScreen from "../[id]";

const mockGetDocument = jest.fn();
const mockCreateSignedUrl = jest.fn();
const mockListAnnotations = jest.fn();
const mockCreateAnnotation = jest.fn();
const mockDeleteAnnotation = jest.fn();
const mockUpdateAnnotation = jest.fn();
const mockListQuestionBank = jest.fn();
const mockGetQuizAvailableCount = jest.fn();
const mockAnswerBankQuestion = jest.fn();
const mockListFlashcards = jest.fn();
const mockListDueFlashcards = jest.fn();
const mockCreateFlashcard = jest.fn();
const mockUpdateFlashcard = jest.fn();
const mockDeleteFlashcard = jest.fn();
const mockSubmitFlashcardReview = jest.fn();
const mockSetFlashcardSuspension = jest.fn();
const mockListDueClozeCards = jest.fn();
const mockSubmitClozeReview = jest.fn();
const mockListNotebookEntries = jest.fn();
const mockCreateNotebookEntry = jest.fn();
const mockUpdateNotebookEntry = jest.fn();
const mockDeleteNotebookEntry = jest.fn();
const mockListDocuments = jest.fn();
const mockGetQuestionBankTree = jest.fn();

const mockGetActiveLearningPlan = jest.fn();
const mockSetPlanLessonDone = jest.fn();

const mockGetTextInk = jest.fn();
const mockUpdateTextInk = jest.fn();
const mockGetMe = jest.fn();
const mockListExplanations = jest.fn();
const mockCreateExplanation = jest.fn();
const mockUpdateExplanation = jest.fn();
const mockDeleteExplanation = jest.fn();

jest.mock("@/lib/api-client", () => ({
  getApiClient: () => ({
    getDocument: mockGetDocument,
    listAnnotations: mockListAnnotations,
    createAnnotation: mockCreateAnnotation,
    deleteAnnotation: mockDeleteAnnotation,
    updateAnnotation: mockUpdateAnnotation,
    listQuestionBank: mockListQuestionBank,
    getQuizAvailableCount: mockGetQuizAvailableCount,
    answerBankQuestion: mockAnswerBankQuestion,
    listFlashcards: mockListFlashcards,
    listDueFlashcards: mockListDueFlashcards,
    createFlashcard: mockCreateFlashcard,
    updateFlashcard: mockUpdateFlashcard,
    deleteFlashcard: mockDeleteFlashcard,
    submitFlashcardReview: mockSubmitFlashcardReview,
    setFlashcardSuspension: mockSetFlashcardSuspension,
    listDueClozeCards: mockListDueClozeCards,
    submitClozeReview: mockSubmitClozeReview,
    listNotebookEntries: mockListNotebookEntries,
    createNotebookEntry: mockCreateNotebookEntry,
    updateNotebookEntry: mockUpdateNotebookEntry,
    deleteNotebookEntry: mockDeleteNotebookEntry,
    listDocuments: mockListDocuments,
    getQuestionBankTree: mockGetQuestionBankTree,
    getActiveLearningPlan: mockGetActiveLearningPlan,
    setPlanLessonDone: mockSetPlanLessonDone,
    getTextInk: mockGetTextInk,
    updateTextInk: mockUpdateTextInk,
    getMe: mockGetMe,
    listExplanations: mockListExplanations,
    createExplanation: mockCreateExplanation,
    updateExplanation: mockUpdateExplanation,
    deleteExplanation: mockDeleteExplanation,
  }),
}));

jest.mock("@/lib/supabase", () => ({
  supabase: { storage: { from: () => ({ createSignedUrl: mockCreateSignedUrl }) } },
}));

// PdfLessonView draws page images and owns a native pinch gesture --
// stubbed here so these tests can verify the screen's mode toggle wiring
// (which component renders, with which props) without drawing a page.
jest.mock("@/lib/pdf-lesson-view", () => {
  // jest.mock()'s factory is hoisted above the module's imports and may not
  // reference an out-of-scope variable, so a top-level `import { Text }`
  // can't be used here -- require() inside the factory is the standard way
  // around that restriction.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require("react-native");
  return {
    PdfLessonView: ({
      documentId,
      tool,
    }: {
      documentId: string;
      tool: { type: string; color?: string } | null;
    }) => (
      <>
        <Text testID="pdf-lesson-view">{documentId}</Text>
        <Text testID="pdf-tool">{tool ? `${tool.type}:${tool.color ?? ""}` : "none"}</Text>
      </>
    ),
  };
});

// The canvas reader is imported whether or not CANVAS_READER selects it,
// and the real one pulls in Reanimated, whose native module is not here.
// Nothing in this file renders it: the screen's job is to hand it a
// document and a height, and pdf-reader.test.tsx tests what it draws.
const mockReaderUndo = jest.fn(() => true);

jest.mock("@/lib/pdf-reader", () => {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { Pressable, Text } = require("react-native");
  const { useEffect, useImperativeHandle } = require("react");
  /* eslint-enable @typescript-eslint/no-require-imports */
  return {
    PdfReader: ({
      documentId,
      tool,
      height,
      onUndoChange,
      ref,
    }: {
      documentId: string;
      tool: { type: string; color?: string } | null;
      onUndoChange?: (canUndo: boolean) => void;
      height: number;
      ref?: React.Ref<{ undo: () => boolean }>;
    }) => {
      useImperativeHandle(ref, () => ({ undo: mockReaderUndo }), []);
      // The real reader reports that it has nothing to step back from when
      // it goes away, since the stack goes with it. The stub has to honour
      // that part of the contract or this screen's half cannot be tested;
      // the reader's half is tested in pdf-reader.test.tsx.
      useEffect(() => () => onUndoChange?.(false), [onUndoChange]);
      return (
        <>
          <Text testID="pdf-reader">{documentId}</Text>
          <Text testID="pdf-reader-height">{String(height)}</Text>
          <Text testID="pdf-tool">{tool ? `${tool.type}:${tool.color ?? ""}` : "none"}</Text>
          {/* Stands in for a mark being made, which is the only thing that
              gives the notch something to step back from. */}
          <Pressable testID="pdf-made-a-mark" onPress={() => onUndoChange?.(true)} />
        </>
      );
    },
  };
});

let mockTabParam: string | undefined;

jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn(), navigate: jest.fn(), canGoBack: jest.fn() },
  useLocalSearchParams: () => ({ id: "d1", tab: mockTabParam }),
  // The screen sets its own options -- it stands iOS's back-swipe down while
  // a tool is in hand -- and there is no navigator here to receive them, so
  // the mock renders them where a test can read them.
  Stack: {
    Screen: ({ options }: { options: { gestureEnabled?: boolean } }) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { Text } = require("react-native");
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const React = require("react");
      return React.createElement(
        Text,
        { testID: "screen-gesture-enabled" },
        String(options.gestureEnabled),
      );
    },
  },
}));

function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <LectureScreen />
    </QueryClientProvider>,
  );
}

/**
 * Marks a range the way a learner does: press and hold on its first letter,
 * then drag to its last. `from` and `to` are the two letters' offsets.
 *
 * The paragraph is laid out one character per line first, so a point picks
 * an exact letter: the real layout comes from the device, and the maths of
 * finding a letter in it has its own tests (lib/text-letters.test.ts).
 */
async function markLetters(text: string, from: number, to: number, block = 0) {
  fireEvent(screen.getByTestId(`markable-text-${block}`), "textLayout", {
    nativeEvent: {
      lines: [...text].map((ch, i) => ({ text: ch, x: 0, y: i * 20, width: 10, height: 20 })),
    },
  });
  const paragraph = screen.getByTestId(`markable-paragraph-${block}`);
  const at = (i: number) => ({
    locationX: 5,
    locationY: i * 20 + 10,
    pageX: 5,
    pageY: i * 20 + 10,
  });
  fireEvent(paragraph, "responderGrant", { nativeEvent: at(from) });
  // The hold is up once the lesson stops scrolling under the finger --
  // waited on rather than slept through, since a busy CI runner can fire the
  // timer late.
  await waitFor(() => expect(screen.getByTestId("lesson-scroll").props.scrollEnabled).toBe(false));
  fireEvent(paragraph, "responderMove", { nativeEvent: at(to) });
  fireEvent(paragraph, "responderRelease", { nativeEvent: at(to) });
}

/**
 * An eraser pass over letters `from`..`to` of a paragraph on the Text sheet.
 * The ink surface takes the touch; the paragraph reports one line per
 * letter, 20pt apart, so a point's y picks the letter.
 */
function eraseLetters(text: string, from: number, to: number, block = 0) {
  fireEvent(screen.getByTestId(`markable-text-${block}`), "textLayout", {
    nativeEvent: {
      lines: [...text].map((ch, i) => ({ text: ch, x: 0, y: i * 20, width: 10, height: 20 })),
    },
  });
  fireEvent(screen.getByTestId(`sheet-block-${block}`), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 300, height: text.length * 20 } },
  });
  const surface = screen.getByTestId("text-ink-surface");
  const left = sheetLeft();
  const at = (i: number) => ({
    locationX: left + 5,
    locationY: i * 20 + 10,
    pageX: 5,
    pageY: i * 20 + 10,
    touches: [{}],
  });
  fireEvent(surface, "responderGrant", { nativeEvent: at(from) });
  fireEvent(surface, "responderMove", { nativeEvent: at(to) });
  fireEvent(surface, "responderRelease", { nativeEvent: at(to) });
}

/** Where the sheet starts inside the ink frame, which spans the screen: the
 * ink surface's touches are measured from the frame's left edge. */
function sheetLeft(): number {
  const frame = Number(screen.getByTestId("text-ink-frame").props.style.width);
  const sheet = Number(screen.getByTestId("text-sheet").props.style.width);
  return (frame - sheet) / 2;
}

function readyDocumentWithParagraph(text: string) {
  return {
    id: "d1",
    title: "Intro to Systems",
    current_version: {
      id: "v1",
      status: "ready",
      error_message: null,
      extracted_content: { blocks: [{ type: "paragraph", text, page: 1 }] },
      created_at: "2026-01-01",
    },
  };
}

beforeEach(() => {
  mockTabParam = undefined;
  mockGetActiveLearningPlan.mockReset().mockResolvedValue({ today: "2026-10-12", plan: null });
  mockSetPlanLessonDone.mockReset();
  mockGetQuestionBankTree.mockReset().mockResolvedValue({ books: [], uncategorized_lessons: [] });
  mockGetDocument.mockReset();
  mockGetTextInk.mockReset().mockResolvedValue({ strokes: [] });
  mockGetMe.mockReset().mockResolvedValue({ id: "u1", email: "l@example.com", role: "user" });
  mockListExplanations.mockReset().mockResolvedValue([]);
  mockCreateExplanation.mockReset().mockResolvedValue({});
  mockUpdateExplanation.mockReset().mockResolvedValue({});
  mockDeleteExplanation.mockReset().mockResolvedValue(undefined);
  mockUpdateTextInk
    .mockReset()
    .mockImplementation((_id: string, data: unknown) => Promise.resolve(data));
  mockCreateSignedUrl.mockReset();
  mockListAnnotations.mockReset().mockResolvedValue([]);
  mockCreateAnnotation.mockReset().mockResolvedValue({});
  mockDeleteAnnotation.mockReset().mockResolvedValue(undefined);
  mockListQuestionBank.mockReset().mockResolvedValue([]);
  mockGetQuizAvailableCount.mockReset().mockResolvedValue({ available: 0 });
  mockAnswerBankQuestion.mockReset();
  mockListFlashcards.mockReset().mockResolvedValue([]);
  mockListDueFlashcards.mockReset().mockResolvedValue([]);
  mockCreateFlashcard.mockReset();
  mockUpdateFlashcard.mockReset();
  mockDeleteFlashcard.mockReset().mockResolvedValue(undefined);
  mockSubmitFlashcardReview.mockReset();
  mockSetFlashcardSuspension.mockReset().mockResolvedValue({
    id: "s1",
    flashcard_id: "f1",
    suspended: true,
    ease_factor: 2.5,
    interval_days: 1,
    repetitions: 1,
    due_at: "2026-10-07T00:00:00Z",
    last_reviewed_at: null,
  });
  mockListDueClozeCards.mockReset().mockResolvedValue([]);
  mockSubmitClozeReview.mockReset();
  mockListNotebookEntries.mockReset().mockResolvedValue([]);
  mockCreateNotebookEntry.mockReset();
  mockUpdateNotebookEntry.mockReset();
  mockDeleteNotebookEntry.mockReset();
  mockListDocuments.mockReset().mockResolvedValue([]);
  (router.push as jest.Mock).mockReset();
});

/** A hidden cloze gap, hints on or off: "[ m___ ]" or "[ … ]". */
const GAP = /^\[ .+ \]$/;

test("renders extracted headings and paragraphs when ready", async () => {
  mockGetDocument.mockResolvedValue({
    id: "d1",
    title: "Intro to Systems",
    current_version: {
      id: "v1",
      status: "ready",
      error_message: null,
      extracted_content: {
        blocks: [
          { type: "heading", text: "Introduction", page: 1 },
          { type: "paragraph", text: "This is the body text.", page: 1 },
        ],
      },
      created_at: "2026-01-01",
    },
  });

  renderScreen();

  expect(await screen.findByText("Intro to Systems")).toBeTruthy();
  expect(await screen.findByText("Introduction")).toBeTruthy();
  expect(screen.getByText("This is the body text.")).toBeTruthy();
});

test("the PDF/Text toggle does not appear when the lesson has no lecture PDF", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();

  expect(await screen.findByText("Hello world")).toBeTruthy();
  expect(screen.queryByText("PDF")).toBeNull();
});

test("switching to PDF mode renders the lecture PDF and hides the text content", async () => {
  mockGetDocument.mockResolvedValue({
    ...readyDocumentWithParagraph("Hello world"),
    lecture_pdf: {
      status: "ready",
      error_message: null,
      storage_path: "lectures/book.pdf",
      page_count: 12,
    },
  });

  renderScreen();

  expect(await screen.findByText("Hello world")).toBeTruthy();
  const pdfToggle = screen.getByText("PDF");

  fireEvent.press(pdfToggle);

  expect(await screen.findByTestId("pdf-reader")).toBeTruthy();
  expect(screen.queryByText("Hello world")).toBeNull();

  fireEvent.press(screen.getByText("Text"));
  expect(await screen.findByText("Hello world")).toBeTruthy();
  expect(screen.queryByTestId("pdf-reader")).toBeNull();
});

test("the reader is given the screen below the title, and stops above the tab bar", async () => {
  mockGetDocument.mockResolvedValue({
    ...readyDocumentWithParagraph("Hello world"),
    lecture_pdf: {
      status: "ready",
      error_message: null,
      storage_path: "lectures/book.pdf",
      page_count: 12,
    },
  });

  renderScreen();
  await screen.findByText("Hello world");
  fireEvent.press(screen.getByText("PDF"));

  const box = await screen.findByTestId("pdf-reader-box");
  fireEvent(box, "layout", { nativeEvent: { layout: { x: 0, y: 300, width: 300, height: 0 } } });

  // The bottom tab bar floats over the content, so the reader has to stop
  // short of it: otherwise the foot of every page is behind the bar, and so
  // is every tap meant for it.
  const windowHeight = Dimensions.get("window").height;
  const height = Number(screen.getByTestId("pdf-reader-height").props.children);
  expect(height).toBe(windowHeight - 300 - 140);
  expect(height).toBeGreaterThan(0);
});

test("Undo is offered over a PDF page, greyed out until something is marked", async () => {
  mockGetDocument.mockResolvedValue({
    ...readyDocumentWithParagraph("Hello world"),
    lecture_pdf: {
      status: "ready",
      error_message: null,
      storage_path: "lectures/book.pdf",
      page_count: 12,
    },
  });

  renderScreen();
  await screen.findByText("Hello world");

  // The text view has a stack of its own now, so the notch offers Undo
  // there too -- greyed out until that lesson's annotations are changed.
  const textUndo = screen.getByLabelText("Undo");
  expect(textUndo.props.accessibilityState.disabled).toBe(true);

  fireEvent.press(screen.getByText("PDF"));
  const undo = await screen.findByLabelText("Undo");
  expect(undo.props.accessibilityState.disabled).toBe(true);

  // Pressing it with nothing to undo must not reach the reader.
  fireEvent.press(undo);
  expect(mockReaderUndo).not.toHaveBeenCalled();

  fireEvent.press(screen.getByTestId("pdf-made-a-mark"));
  const armed = screen.getByLabelText("Undo");
  expect(armed.props.accessibilityState.disabled).toBe(false);

  fireEvent.press(armed);
  expect(mockReaderUndo).toHaveBeenCalledTimes(1);
});

test("leaving the PDF view takes its undo history with it", async () => {
  mockGetDocument.mockResolvedValue({
    ...readyDocumentWithParagraph("Hello world"),
    lecture_pdf: {
      status: "ready",
      error_message: null,
      storage_path: "lectures/book.pdf",
      page_count: 12,
    },
  });

  renderScreen();
  await screen.findByText("Hello world");
  fireEvent.press(screen.getByText("PDF"));
  await screen.findByTestId("pdf-reader");
  fireEvent.press(screen.getByTestId("pdf-made-a-mark"));
  expect(screen.getByLabelText("Undo").props.accessibilityState.disabled).toBe(false);

  // The stack lives in the reader, so it goes when the reader does -- and
  // the notch must not go on offering a step back into one that is gone.
  fireEvent.press(screen.getByText("Text"));
  await screen.findByText("Hello world");
  fireEvent.press(screen.getByText("PDF"));

  expect((await screen.findByLabelText("Undo")).props.accessibilityState.disabled).toBe(true);
});

test("undoing a highlight in the text view deletes the mark it made", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("alpha beta gamma delta"));
  mockListAnnotations.mockResolvedValue([]);
  mockCreateAnnotation.mockResolvedValue({
    id: "new1",
    document_version_id: "v1",
    type: "highlight",
    block_index: 0,
    start_offset: 6,
    end_offset: 16,
    note_text: null,
    color: "green",
    created_at: "2026-01-01",
  });

  renderScreen();
  await screen.findByText("alpha beta gamma delta");

  fireEvent.press(screen.getByLabelText("Highlight — green"));
  await markLetters("alpha beta gamma delta", 6, 15); // "beta gamma"
  await waitFor(() => expect(mockCreateAnnotation).toHaveBeenCalled());

  // Marking armed the notch; stepping back deletes the row it just made.
  const undo = await screen.findByLabelText("Undo");
  await waitFor(() => expect(undo.props.accessibilityState.disabled).toBe(false));
  fireEvent.press(undo);

  await waitFor(() => expect(mockDeleteAnnotation).toHaveBeenCalledWith("d1", "new1"));
  // And the stack is empty again, so the button goes back to being inert.
  await waitFor(() =>
    expect(screen.getByLabelText("Undo").props.accessibilityState.disabled).toBe(true),
  );
});

test("undoing a note deletes the note that was written", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world again"));
  mockListAnnotations.mockResolvedValue([]);
  mockCreateAnnotation.mockResolvedValue({
    id: "n1",
    document_version_id: "v1",
    type: "margin_note",
    block_index: 0,
    start_offset: 0,
    end_offset: 11,
    note_text: "About the opening",
    color: null,
    created_at: "2026-01-01",
  });

  renderScreen();
  await screen.findByText("Hello world again");

  fireEvent.press(screen.getByLabelText("Note"));
  await screen.findByTestId("markable-paragraph-0");
  await markLetters("Hello world again", 0, 10);
  fireEvent.changeText(await screen.findByPlaceholderText("Note..."), "About the opening");
  fireEvent.press(screen.getByText("Save"));
  await waitFor(() => expect(mockCreateAnnotation).toHaveBeenCalled());

  fireEvent.press(await screen.findByLabelText("Undo"));
  await waitFor(() => expect(mockDeleteAnnotation).toHaveBeenCalledWith("d1", "n1"));
});

test("undoing a deleted note writes it again, anchor and words intact", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "margin_note",
      block_index: 0,
      start_offset: null,
      end_offset: null,
      note_text: "Remember this",
      color: null,
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();

  fireEvent.press(await screen.findByText("note"));
  fireEvent.press(await screen.findByText("Delete"));
  await waitFor(() => expect(mockDeleteAnnotation).toHaveBeenCalledWith("d1", "a1"));

  fireEvent.press(await screen.findByLabelText("Undo"));

  // A note has no restore endpoint, so it comes back as a new row carrying
  // the same anchor and the same words -- and without the identity the
  // server gives a fresh one.
  await waitFor(() =>
    expect(mockCreateAnnotation).toHaveBeenCalledWith("d1", {
      type: "margin_note",
      block_index: 0,
      start_offset: null,
      end_offset: null,
      note_text: "Remember this",
      color: null,
    }),
  );
});

test.each(["failed", "processing"] as const)(
  "the PDF/Text toggle does not appear when the lecture PDF is %s",
  async (status) => {
    mockGetDocument.mockResolvedValue({
      ...readyDocumentWithParagraph("Hello world"),
      lecture_pdf: {
        status,
        error_message: status === "failed" ? "Checksum mismatch" : null,
        storage_path: "lectures/book.pdf",
        page_count: 1,
      },
    });

    renderScreen();

    // Offering the toggle for a PDF that never processed dead-ends the
    // learner in "Failed to load the lecture PDF." The text lesson is still
    // perfectly readable, so the PDF simply isn't offered.
    expect(await screen.findByText("Hello world")).toBeTruthy();
    expect(screen.queryByText("PDF")).toBeNull();
    expect(screen.queryByTestId("pdf-reader")).toBeNull();
  },
);

test("shows a processing message while still processing", async () => {
  mockGetDocument.mockResolvedValue({
    id: "d1",
    title: "Intro to Systems",
    current_version: {
      id: "v1",
      status: "processing",
      error_message: null,
      extracted_content: null,
      created_at: "2026-01-01",
    },
  });

  renderScreen();

  expect(await screen.findByText("Processing...")).toBeTruthy();
});

test("shows the error message when processing failed", async () => {
  mockGetDocument.mockResolvedValue({
    id: "d1",
    title: "Intro to Systems",
    current_version: {
      id: "v1",
      status: "failed",
      error_message: "No extractable text found",
      extracted_content: null,
      created_at: "2026-01-01",
    },
  });

  renderScreen();

  expect(await screen.findByText(/No extractable text found/)).toBeTruthy();
});

test("shows a fetch error", async () => {
  mockGetDocument.mockRejectedValue(new Error("Not found"));

  renderScreen();

  expect(await screen.findByText(/Not found/)).toBeTruthy();
});

test("renders an image block using a signed URL", async () => {
  mockGetDocument.mockResolvedValue({
    id: "d1",
    title: "Intro to Systems",
    current_version: {
      id: "v1",
      status: "ready",
      error_message: null,
      extracted_content: {
        blocks: [
          { type: "heading", text: "Introduction", page: 1 },
          { type: "image", page: 1, image_path: "v1/images/1.png" },
        ],
      },
      created_at: "2026-01-01",
    },
  });
  mockCreateSignedUrl.mockResolvedValue({
    data: { signedUrl: "https://signed.example.com/v1/images/1.png" },
    error: null,
  });

  renderScreen();

  const image = await screen.findByTestId("extracted-image");
  expect(image.props.source.uri).toBe("https://signed.example.com/v1/images/1.png");
  expect(mockCreateSignedUrl).toHaveBeenCalledWith("v1/images/1.png", 3600);
});

test("shows an error if the signed URL request fails", async () => {
  mockGetDocument.mockResolvedValue({
    id: "d1",
    title: "Intro to Systems",
    current_version: {
      id: "v1",
      status: "ready",
      error_message: null,
      extracted_content: { blocks: [{ type: "image", page: 1, image_path: "v1/images/1.png" }] },
      created_at: "2026-01-01",
    },
  });
  mockCreateSignedUrl.mockResolvedValue({ data: null, error: new Error("expired") });

  renderScreen();

  expect(await screen.findByText("Failed to load image.")).toBeTruthy();
});

test("renders an existing highlight created on web as a highlighted span", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "highlight",
      block_index: 0,
      start_offset: 6,
      end_offset: 11,
      note_text: null,
      color: "yellow",
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();

  expect(await screen.findByText("world")).toBeTruthy();
  expect(screen.getByText("Hello ")).toBeTruthy();
});

test("renders a range-anchored margin note on its passage, with its marker there", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "margin_note",
      block_index: 0,
      start_offset: 6,
      end_offset: 11,
      note_text: "Check this later",
      color: null,
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();

  // The marker is inline, where the passage ends -- not a badge after the
  // paragraph, which is where every note used to land however it was
  // anchored. The passage itself is marked, so it is visible which words
  // the note is about.
  const marker = await screen.findByTestId("note-marker-a1");
  expect(screen.queryByText("note")).toBeNull();
  expect(screen.getByText("Hello ")).toBeTruthy();
  expect(screen.getByText("world")).toBeTruthy();

  fireEvent.press(marker);
  expect(await screen.findByDisplayValue("Check this later")).toBeTruthy();
});

test("a highlight drawn over a note does not hide the note's marker", async () => {
  // `spliceAnnotations` picks one winner per sub-range, newest first, so a
  // highlight made after a note used to take the whole run -- marker and all
  // -- and a phone has nowhere else to reach that note from.
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "margin_note",
      block_index: 0,
      start_offset: 6,
      end_offset: 11,
      note_text: "Check this later",
      color: null,
      created_at: "2026-01-01",
    },
    {
      id: "a2",
      document_version_id: "v1",
      type: "highlight",
      block_index: 0,
      start_offset: 0,
      end_offset: 11,
      note_text: null,
      color: "yellow",
      created_at: "2026-02-01",
    },
  ]);

  renderScreen();

  fireEvent.press(await screen.findByTestId("note-marker-a1"));
  expect(await screen.findByDisplayValue("Check this later")).toBeTruthy();
});

test("an inline note's marker goes after the word, never into the middle of it", async () => {
  // A note taken from a drag that stopped mid-word used to put its marker
  // exactly there, breaking the word in two around the bubble.
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world again"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "margin_note",
      block_index: 0,
      start_offset: 6,
      end_offset: 9,
      note_text: "Half a word",
      color: null,
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();

  // The note is anchored to "wor"; its marker sits after "world".
  expect(await screen.findByText(/world ✎/)).toBeTruthy();
  fireEvent.press(screen.getByTestId("note-marker-a1"));
  expect(await screen.findByDisplayValue("Half a word")).toBeTruthy();
});

test("the note tool anchors a note to the words you pick", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world again"));
  mockListAnnotations.mockResolvedValue([]);

  renderScreen();
  await screen.findByText("Hello world again");

  // Notes are picked the way highlights are: hold, then drag. Before, the
  // only note the phone could make covered the whole paragraph.
  fireEvent.press(screen.getByLabelText("Note"));
  await screen.findByTestId("markable-paragraph-0");
  await markLetters("Hello world again", 0, 10); // "Hello world"

  fireEvent.changeText(await screen.findByPlaceholderText("Note..."), "About the opening");
  fireEvent.press(screen.getByText("Save"));

  await waitFor(() =>
    expect(mockCreateAnnotation).toHaveBeenCalledWith("d1", {
      type: "margin_note",
      block_index: 0,
      start_offset: 0,
      end_offset: 11,
      note_text: "About the opening",
    }),
  );
});

test("renders an existing margin note as a badge and reveals its text when pressed", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "margin_note",
      block_index: 0,
      start_offset: null,
      end_offset: null,
      note_text: "Remember this",
      color: null,
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();

  const badge = await screen.findByText("note");
  expect(screen.queryByText("Remember this")).toBeNull();

  fireEvent.press(badge);

  expect(await screen.findByDisplayValue("Remember this")).toBeTruthy();
});

test("editing an open note saves the new text in place on Close", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "margin_note",
      block_index: 0,
      start_offset: null,
      end_offset: null,
      note_text: "Remember this",
      color: null,
      created_at: "2026-01-01",
    },
  ]);
  mockUpdateAnnotation.mockResolvedValue({});

  renderScreen();
  fireEvent.press(await screen.findByText("note"));
  fireEvent.changeText(await screen.findByLabelText("Note text"), "Remember this too");
  fireEvent.press(screen.getByText("Close"));

  await waitFor(() =>
    expect(mockUpdateAnnotation).toHaveBeenCalledWith("d1", "a1", {
      note_text: "Remember this too",
    }),
  );
  expect(mockDeleteAnnotation).not.toHaveBeenCalled();
});

test("long-pressing a paragraph shows a Notes/Explain menu, and Notes opens the composer", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();

  await screen.findByText("Hello world");
  fireEvent(screen.getByTestId("paragraph-0"), "longPress");

  // Queried by accessibility label, not text — the header's own "Notes"
  // button (whole-lesson notes panel) has the same visible text.
  fireEvent.press(await screen.findByLabelText("Add note"));

  const input = await screen.findByPlaceholderText("Note...");
  fireEvent.changeText(input, "Check this later");
  fireEvent.press(screen.getByText("Save"));

  await waitFor(() =>
    expect(mockCreateAnnotation).toHaveBeenCalledWith("d1", {
      type: "margin_note",
      block_index: 0,
      note_text: "Check this later",
    }),
  );
});

test("long-pressing a paragraph and choosing Explain shows a coming-soon message", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();

  await screen.findByText("Hello world");
  fireEvent(screen.getByTestId("paragraph-0"), "longPress");

  fireEvent.press(await screen.findByText("Explain"));

  expect(await screen.findByText("AI explanations are coming soon.")).toBeTruthy();
  expect(screen.queryByPlaceholderText("Note...")).toBeNull();

  fireEvent.press(screen.getByText("Got it"));

  await waitFor(() => expect(screen.queryByText("AI explanations are coming soon.")).toBeNull());
});

test("deleting a note from its modal calls the delete endpoint", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "margin_note",
      block_index: 0,
      start_offset: null,
      end_offset: null,
      note_text: "Remember this",
      color: null,
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();

  fireEvent.press(await screen.findByText("note"));
  fireEvent.press(await screen.findByText("Delete"));

  await waitFor(() => expect(mockDeleteAnnotation).toHaveBeenCalledWith("d1", "a1"));
});

test("renders a chapter breadcrumb when the lesson is organized", async () => {
  mockGetDocument.mockResolvedValue({
    ...readyDocumentWithParagraph("Hello world"),
    chapter: { id: "c1", book_id: "b1", title: "Chapter One" },
  });

  renderScreen();

  expect(await screen.findByText("Chapter One")).toBeTruthy();
});

test("omits the breadcrumb when the lesson is uncategorized", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();

  await screen.findByText("Hello world");
  expect(screen.queryByText(/Chapter One/)).toBeNull();
});

test("the Quizzes tab lists this lesson's questions without the answer key", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListQuestionBank.mockResolvedValue([
    {
      id: "q1",
      prompt: "Which drug lowers preload?",
      kind: "single",
      difficulty: "medium",
      points_possible: 4,
      document_id: "d1",
      options: [
        { id: "a", text: "Nitrates" },
        { id: "b", text: "Vasopressors" },
      ],
      tags: [{ id: "t1", slug: "cardiology", label: "Cardiology" }],
    },
  ]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Quizzes"));

  expect(await screen.findByText("Which drug lowers preload?")).toBeTruthy();
  expect(screen.getByText("Nitrates")).toBeTruthy();
  // Scoped to this lesson by document_id — a question's provenance.
  expect(mockListQuestionBank).toHaveBeenCalledWith({ documentIds: ["d1"] });
});

test("the Quizzes tab marks a question answered on a previous visit", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListQuestionBank.mockResolvedValue([
    {
      id: "q1",
      prompt: "Which drug lowers preload?",
      kind: "single",
      difficulty: "medium",
      points_possible: 4,
      document_id: "d1",
      options: [{ id: "a", text: "Nitrates" }],
      tags: [],
      progress: {
        outcome: "correct",
        points_awarded: 4,
        points_possible: 4,
        attempt_count: 1,
        last_answered_at: "2026-09-30T10:00:00Z",
      },
    },
  ]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Quizzes"));

  expect(await screen.findByLabelText("Answered correctly, 4 of 4 points")).toBeTruthy();
});

test("the Quizzes tab says so when the lesson has no questions", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListQuestionBank.mockResolvedValue([]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Quizzes"));

  expect(await screen.findByText("No questions for this lesson yet.")).toBeTruthy();
});

test("the Quizzes tab links through to the Exam Hub", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Quizzes"));
  fireEvent.press(await screen.findByText("Practise in an exam →"));

  expect(router.push).toHaveBeenCalledWith("/exams");
});

function officialCard(overrides: Record<string, unknown> = {}) {
  return {
    id: "f1",
    document_id: "d1",
    front_text: "What is a CDN?",
    back_text: "A content delivery network.",
    scope: "official",
    is_mine: false,
    due_at: null,
    is_new: true,
    next_intervals: { again: 1, hard: 1, good: 1, easy: 1 },
    ...overrides,
  };
}

test("the Flashcards tab shows the front only until the card is tapped", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([officialCard()]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));

  expect(await screen.findByText("What is a CDN?")).toBeTruthy();
  // The back ships with the deck but must not be rendered before the tap —
  // that reveal-on-demand is the whole interaction.
  expect(screen.queryByText("A content delivery network.")).toBeNull();
  expect(screen.getByText("Tap to reveal")).toBeTruthy();

  fireEvent.press(screen.getByText("What is a CDN?"));

  expect(await screen.findByText("A content delivery network.")).toBeTruthy();
  for (const label of ["Again", "Hard", "Good", "Easy"]) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  // Each grade shows the interval it would schedule (all 1 day for a new card).
  expect(screen.getAllByText("1d")).toHaveLength(4);
});

test("grading a flashcard submits the rating and reports the next interval", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([officialCard()]);
  mockSubmitFlashcardReview.mockResolvedValue({
    id: "s1",
    flashcard_id: "f1",
    ease_factor: 2.5,
    interval_days: 1,
    repetitions: 1,
    due_at: "2026-10-07T00:00:00Z",
    last_reviewed_at: "2026-10-06T00:00:00Z",
  });

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  fireEvent.press(await screen.findByText("What is a CDN?"));
  fireEvent.press(screen.getByText("Good"));

  await waitFor(() => expect(mockSubmitFlashcardReview).toHaveBeenCalledWith("f1", "good"));
  expect(await screen.findByText("Next review in 1 day.")).toBeTruthy();
  expect(
    await screen.findByText("You're all caught up — nothing to review right now."),
  ).toBeTruthy();
});

test("the Flashcards tab says so when the lesson has no cards at all", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));

  expect(
    await screen.findByText(
      "No flashcards for this lesson yet. Add your own, or check back for official ones.",
    ),
  ).toBeTruthy();
});

test("the scope toggle narrows the deck to the learner's own cards", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([officialCard()]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  await screen.findByText("What is a CDN?");

  fireEvent.press(screen.getByText("Mine"));

  await waitFor(() =>
    expect(mockListDueFlashcards).toHaveBeenCalledWith("d1", { scope: "personal" }),
  );
});

test("a learner can add their own card to the lesson", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([]);
  mockCreateFlashcard.mockResolvedValue({
    id: "f2",
    document_id: "d1",
    front_text: "Mnemonic?",
    back_text: "Remember it like this.",
    scope: "personal",
    status: "published",
    order_index: 0,
    is_mine: true,
  });

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  fireEvent.press(await screen.findByText("Add a card"));

  fireEvent.changeText(screen.getByLabelText("Front"), "Mnemonic?");
  fireEvent.changeText(screen.getByLabelText("Back"), "Remember it like this.");
  fireEvent.press(screen.getByText("Save card"));

  await waitFor(() =>
    expect(mockCreateFlashcard).toHaveBeenCalledWith("d1", {
      front_text: "Mnemonic?",
      back_text: "Remember it like this.",
    }),
  );
});

test("gaps hint the first letter and length until hints are switched off", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("The femur is long."));
  mockListDueClozeCards.mockResolvedValue([
    { id: "c1", document_id: "d1", block_index: 0, start_offset: 4, end_offset: 9 },
  ]);

  renderScreen();
  await screen.findByText(/The femur is long\./);
  fireEvent.press(screen.getByText("Review"));

  expect(await screen.findByText("[ f____ ]")).toBeTruthy();
  fireEvent.press(screen.getByLabelText("Letter hints in the gaps"));
  expect(await screen.findByText("[ … ]")).toBeTruthy();
  expect(screen.queryByText("[ f____ ]")).toBeNull();
});

test("the Review tab shows the whole lesson with the due word blanked, then reveals it on demand", async () => {
  mockGetDocument.mockResolvedValue({
    id: "d1",
    title: "Intro to Systems",
    current_version: {
      id: "v1",
      status: "ready",
      error_message: null,
      extracted_content: {
        blocks: [
          { type: "heading", text: "Cell Biology", page: 1 },
          { type: "paragraph", text: "The mitochondria produces energy.", page: 1 },
        ],
      },
      created_at: "2026-01-01",
    },
  });
  mockListDueClozeCards.mockResolvedValue([
    { id: "c1", document_id: "d1", block_index: 1, start_offset: 4, end_offset: 16 },
  ]);

  renderScreen();
  await screen.findByText(/The mitochondria produces energy\./);

  fireEvent.press(screen.getByText("Review"));

  // The whole lesson (heading included) stays visible during review, not
  // just the paragraph containing the due word.
  expect(await screen.findByText("Cell Biology")).toBeTruthy();
  expect(await screen.findByText(GAP)).toBeTruthy();
  expect(screen.queryByText("mitochondria")).toBeNull();
  expect(await screen.findByText("1 word left to review")).toBeTruthy();

  fireEvent.press(screen.getByText("Show"));

  expect(screen.getByText("mitochondria")).toBeTruthy();
  expect(screen.queryByText(GAP)).toBeNull();
  for (const label of ["Again", "Hard", "Good", "Easy"]) {
    expect(screen.getByText(label)).toBeTruthy();
  }
});

test("two due words in the same paragraph are revealed one at a time, in order", async () => {
  mockGetDocument.mockResolvedValue(
    readyDocumentWithParagraph("The database index accelerates lookups."),
  );
  mockListDueClozeCards.mockResolvedValue([
    { id: "c1", document_id: "d1", block_index: 0, start_offset: 4, end_offset: 12 }, // "database"
    { id: "c2", document_id: "d1", block_index: 0, start_offset: 13, end_offset: 18 }, // "index"
  ]);

  renderScreen();
  await screen.findByText(/The database index accelerates lookups\./);
  fireEvent.press(screen.getByText("Review"));

  expect(await screen.findAllByText(GAP)).toHaveLength(2);
  expect(screen.getByText("2 words left to review")).toBeTruthy();

  fireEvent.press(screen.getByText("Show"));
  expect(screen.getByText("database")).toBeTruthy();
  expect(screen.getAllByText(GAP)).toHaveLength(1); // "index" still queued

  fireEvent.press(screen.getByText("Good"));
  await waitFor(() => expect(screen.getByText("1 word left to review")).toBeTruthy());
  expect(screen.getByText(/database/)).toBeTruthy(); // stays revealed (merged into plain text)
  expect(screen.getByText(GAP)).toBeTruthy(); // "index" still hidden, Show not pressed yet

  fireEvent.press(screen.getByText("Show"));
  expect(screen.getByText("index")).toBeTruthy();
  expect(screen.queryByText(GAP)).toBeNull();
});

test("grading a Review word submits the rating and shows the next-interval feedback", async () => {
  mockGetDocument.mockResolvedValue(
    readyDocumentWithParagraph("The mitochondria produces energy."),
  );
  mockListDueClozeCards.mockResolvedValue([
    { id: "c1", document_id: "d1", block_index: 0, start_offset: 4, end_offset: 16 },
  ]);
  mockSubmitClozeReview.mockResolvedValue({
    id: "s1",
    cloze_card_id: "c1",
    ease_factor: 2.5,
    interval_days: 6,
    repetitions: 2,
    due_at: "2026-01-07",
    last_reviewed_at: "2026-01-01",
  });

  renderScreen();
  await screen.findByText(/The mitochondria produces energy\./);
  fireEvent.press(screen.getByText("Review"));
  fireEvent.press(await screen.findByText("Show"));
  fireEvent.press(screen.getByText("Good"));

  await waitFor(() => expect(mockSubmitClozeReview).toHaveBeenCalledWith("d1", "c1", "good"));
  expect(await screen.findByText("Next review in 6 days.")).toBeTruthy();
});

test("the Review tab shows an empty state, with the lesson still fully readable, when nothing is due", async () => {
  mockGetDocument.mockResolvedValue(
    readyDocumentWithParagraph("The mitochondria produces energy."),
  );
  mockListDueClozeCards.mockResolvedValue([]);

  renderScreen();
  await screen.findByText(/The mitochondria produces energy\./);
  fireEvent.press(screen.getByText("Review"));

  expect(
    await screen.findByText("You're all caught up — nothing to review right now."),
  ).toBeTruthy();
  expect(screen.getByText(/The mitochondria produces energy\./)).toBeTruthy();
});

test("a ?tab=review deep link (e.g. from the review dashboard) opens straight to the Review tab", async () => {
  mockTabParam = "review";
  mockGetDocument.mockResolvedValue(
    readyDocumentWithParagraph("The mitochondria produces energy."),
  );
  mockListDueClozeCards.mockResolvedValue([]);

  renderScreen();

  expect(
    await screen.findByText("You're all caught up — nothing to review right now."),
  ).toBeTruthy();
});

test("switching back to the Lesson tab restores the reader content", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Quizzes"));
  expect(screen.queryByText("Hello world")).toBeNull();

  fireEvent.press(screen.getByText("Lesson"));
  expect(await screen.findByText("Hello world")).toBeTruthy();
});

test("the Notes overlay lists notes and lets the user open one to edit", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListNotebookEntries.mockResolvedValue([
    { id: "n1", type: "text", content: "Existing note", strokes: null },
  ]);
  mockUpdateNotebookEntry.mockResolvedValue({
    id: "n1",
    type: "text",
    content: "Updated note",
    strokes: null,
  });

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByLabelText("Notes"));

  fireEvent.press(await screen.findByText("Existing note"));
  const textarea = await screen.findByDisplayValue("Existing note");

  fireEvent.changeText(textarea, "Updated note");
  fireEvent.press(screen.getByText("Save"));

  await screen.findByText("Saved.");
  expect(mockUpdateNotebookEntry).toHaveBeenCalledWith("n1", { content: "Updated note" });
});

test("the Notes overlay shows an empty state and creates a new note tagged with the current lesson", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockCreateNotebookEntry.mockResolvedValue({
    id: "n2",
    type: "text",
    content: "New note",
    strokes: null,
  });

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByLabelText("Notes"));
  expect(await screen.findByText("No notes yet.")).toBeTruthy();

  fireEvent.press(screen.getByText("+ Text"));
  fireEvent.changeText(screen.getByPlaceholderText("Title"), "New note");
  fireEvent.press(screen.getByText("Save"));

  await waitFor(() =>
    expect(mockCreateNotebookEntry).toHaveBeenCalledWith({
      type: "text",
      content: "New note",
      source_document_id: "d1",
    }),
  );
});

test("the Notes overlay closes via its Close button", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByLabelText("Notes"));
  await screen.findByText("No notes yet.");

  fireEvent.press(screen.getByLabelText("Close"));

  await waitFor(() => expect(screen.queryByText("No notes yet.")).toBeNull());
});

test("the Contents overlay falls back to the Uncategorized bucket when the lesson has no chapter", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDocuments.mockResolvedValue([
    { id: "d1", title: "Intro to Systems", created_at: "2026-01-01", status: "ready" },
  ]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByLabelText("Contents"));

  await waitFor(() => expect(mockListDocuments).toHaveBeenCalledWith("none"));
});

test("a highlight renders with its stored color", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "highlight",
      block_index: 0,
      start_offset: 0,
      end_offset: 5,
      note_text: null,
      color: "green",
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();

  const mark = await screen.findByText("Hello");
  // Green is the design's fifth marker, from the shared tokens. Flattened
  // because a run can carry a note's underline as well as a highlight's
  // fill, and this test is about the colour, not about the composition.
  expect(StyleSheet.flatten(mark.props.style)).toEqual({
    backgroundColor: lightColors.highlight4,
  });
});

test("with the yellow highlight armed, hold and drag highlights exactly those letters", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByLabelText("Highlight — yellow"));

  // Swapped to the markable paragraph — the long-press Pressable is gone.
  expect(screen.queryByTestId("paragraph-0")).toBeNull();
  expect(screen.getByText("Press and hold, then drag across the text to mark it.")).toBeTruthy();

  // From the second "l" of "Hello" to the "o" of "world": letter by letter,
  // so it starts and stops inside the words.
  await markLetters("Hello world", 3, 7);

  await waitFor(() =>
    expect(mockCreateAnnotation).toHaveBeenCalledWith("d1", {
      type: "highlight",
      block_index: 0,
      start_offset: 3,
      end_offset: 8,
      color: "yellow",
    }),
  );
});

test("a quick swipe over the text scrolls instead of marking", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();
  await screen.findByText("Hello world");
  fireEvent.press(screen.getByLabelText("Highlight — yellow"));

  const paragraph = await screen.findByTestId("markable-paragraph-0");
  fireEvent(paragraph, "responderGrant", {
    nativeEvent: { locationX: 5, locationY: 10, pageX: 5, pageY: 10 },
  });
  // Moving before the hold is up is a scroll.
  fireEvent(paragraph, "responderMove", { nativeEvent: { pageX: 5, pageY: 80 } });
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  fireEvent(paragraph, "responderRelease", { nativeEvent: {} });

  expect(mockCreateAnnotation).not.toHaveBeenCalled();
});

test("deactivating the tool restores long-press-for-notes on the paragraph", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();
  await screen.findByText("Hello world");

  const yellowSwatch = screen.getByLabelText("Highlight — yellow");
  fireEvent.press(yellowSwatch);
  expect(screen.queryByTestId("paragraph-0")).toBeNull();

  fireEvent.press(yellowSwatch);
  expect(await screen.findByTestId("paragraph-0")).toBeTruthy();
  expect(screen.queryByTestId("markable-paragraph-0")).toBeNull();
});

test("a second colour over a highlight replaces the part it covers", async () => {
  // Two marks over the same words used to pile up: the renderers resolved
  // that by creation time, and erasing next door -- which deletes and
  // recreates what it trims -- could bring the buried colour back to the top.
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("alpha beta gamma delta"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "highlight",
      block_index: 0,
      start_offset: 0,
      end_offset: 22,
      note_text: null,
      color: "yellow",
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();
  await screen.findByText("alpha beta gamma delta");

  fireEvent.press(screen.getByLabelText("Highlight — green"));
  await markLetters("alpha beta gamma delta", 6, 15); // "beta gamma"

  await waitFor(() => expect(mockDeleteAnnotation).toHaveBeenCalledWith("d1", "a1"));
  // The yellow either side comes back...
  expect(mockCreateAnnotation).toHaveBeenCalledWith("d1", {
    type: "highlight",
    block_index: 0,
    start_offset: 0,
    end_offset: 6,
    note_text: null,
    color: "yellow",
  });
  expect(mockCreateAnnotation).toHaveBeenCalledWith("d1", {
    type: "highlight",
    block_index: 0,
    start_offset: 16,
    end_offset: 22,
    note_text: null,
    color: "yellow",
  });
  // ...and only the new colour covers the words that were marked.
  expect(mockCreateAnnotation).toHaveBeenCalledWith("d1", {
    type: "highlight",
    block_index: 0,
    start_offset: 6,
    end_offset: 16,
    color: "green",
  });
});

test("the eraser splits a highlight when the erased words are in the middle", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("alpha beta gamma delta"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "highlight",
      block_index: 0,
      start_offset: 0,
      end_offset: 22,
      note_text: null,
      color: "blue",
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();
  await screen.findByText("alpha beta gamma delta");

  fireEvent.press(screen.getByLabelText("Eraser"));
  eraseLetters("alpha beta gamma delta", 6, 15); // "beta gamma"

  await waitFor(() => expect(mockDeleteAnnotation).toHaveBeenCalledWith("d1", "a1"));
  expect(mockCreateAnnotation).toHaveBeenCalledWith("d1", {
    type: "highlight",
    block_index: 0,
    start_offset: 0,
    end_offset: 6,
    note_text: null,
    color: "blue",
  });
  expect(mockCreateAnnotation).toHaveBeenCalledWith("d1", {
    type: "highlight",
    block_index: 0,
    start_offset: 16,
    end_offset: 22,
    note_text: null,
    color: "blue",
  });
});

test("the eraser removes a highlight entirely with no remainder when fully erased", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "highlight",
      block_index: 0,
      start_offset: 0,
      end_offset: 5,
      note_text: null,
      color: "yellow",
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByLabelText("Eraser"));
  eraseLetters("Hello world", 0, 4); // "Hello"

  await waitFor(() => expect(mockDeleteAnnotation).toHaveBeenCalledWith("d1", "a1"));
  expect(mockCreateAnnotation).not.toHaveBeenCalled();
});

/** The lesson's whole deck is listed on demand, from the Flashcards tab's
 * header -- press it, having already pressed Flashcards. */
async function openAllCards() {
  fireEvent.press(await screen.findByText(/^All cards \(/));
}

function lessonCard(overrides: Record<string, unknown> = {}) {
  return {
    id: "f1",
    document_id: "d1",
    front_text: "What is a CDN?",
    back_text: "A content delivery network.",
    scope: "official",
    status: "published",
    order_index: 0,
    is_mine: false,
    suspended: false,
    can_edit: false,
    can_delete: false,
    ...overrides,
  };
}

test("a card can be excluded from reviews straight from the runner", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([officialCard()]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  fireEvent.press(await screen.findByText("What is a CDN?"));
  fireEvent.press(screen.getByText("Exclude this card from reviews"));

  await waitFor(() => expect(mockSetFlashcardSuspension).toHaveBeenCalledWith("f1", true));
  expect(
    await screen.findByText("Excluded from reviews. You can include it again from All cards."),
  ).toBeTruthy();
});

test("an excluded card is still listed, and can be included again", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  // Excluded cards are absent from the deck — the server drops them — so the
  // list is the only route back into the rotation.
  mockListDueFlashcards.mockResolvedValue([]);
  mockListFlashcards.mockResolvedValue([lessonCard({ suspended: true })]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  await openAllCards();

  expect(await screen.findByText("Not in rotation")).toBeTruthy();
  expect(screen.getByText(/1 excluded/)).toBeTruthy();

  fireEvent.press(screen.getByText("Include in reviews"));

  await waitFor(() => expect(mockSetFlashcardSuspension).toHaveBeenCalledWith("f1", false));
});

test("the lesson list offers exclusion on official cards the learner cannot edit", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([]);
  mockListFlashcards.mockResolvedValue([lessonCard({ can_edit: false, can_delete: false })]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  await openAllCards();

  // Suspension writes the caller's own review state, so it applies to shared
  // content; editing and deleting do not.
  expect(await screen.findByText("Exclude from reviews")).toBeTruthy();
  expect(screen.queryByText("Edit")).toBeNull();
  expect(screen.queryByText("Delete")).toBeNull();
});

test("a failed grade is reported rather than silently doing nothing", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([officialCard()]);
  mockSubmitFlashcardReview.mockRejectedValue(new Error("offline"));

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  fireEvent.press(await screen.findByText("What is a CDN?"));
  fireEvent.press(screen.getByText("Good"));

  expect(await screen.findByText("Could not save that rating.")).toBeTruthy();
  // The card must stay in the queue — it was never actually graded.
  expect(screen.getByText("What is a CDN?")).toBeTruthy();
});

test("cancelling an edit discards the draft instead of committing it later", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([]);
  mockListFlashcards.mockResolvedValue([
    lessonCard({ can_edit: true, can_delete: true, front_text: "Mitral valve" }),
  ]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  await openAllCards();
  fireEvent.press(await screen.findByText("Edit"));

  fireEvent.changeText(screen.getByLabelText("Front"), "xxx");
  fireEvent.press(screen.getByText("Cancel"));

  // Reopening must show the stored text, not the abandoned draft — otherwise
  // Save would commit an edit the learner cancelled.
  fireEvent.press(await screen.findByText("Edit"));
  expect(screen.getByLabelText("Front").props.value).toBe("Mitral valve");
});

test("a failed include/exclude toggle is reported, not swallowed", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([]);
  mockListFlashcards.mockResolvedValue([lessonCard({ suspended: true })]);
  mockSetFlashcardSuspension.mockRejectedValue(new Error("offline"));

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  await openAllCards();
  fireEvent.press(await screen.findByText("Include in reviews"));

  // This toggle is the only route back into the rotation, so silence would
  // leave the learner unable to tell the card is still excluded.
  expect(await screen.findByText("Could not include that card.")).toBeTruthy();
});

test("a lesson whose every card is excluded does not claim to have none", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  // The server filters suspended cards out of the deck, so an all-excluded
  // lesson has an empty deck but is not an empty lesson.
  mockListDueFlashcards.mockResolvedValue([]);
  mockListFlashcards.mockResolvedValue([lessonCard({ suspended: true })]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  await openAllCards();

  await screen.findByText("Not in rotation");
  expect(screen.queryByText(/No flashcards for this lesson yet/)).toBeNull();
  expect(screen.getByText("You're all caught up — nothing to review right now.")).toBeTruthy();
});

test("switching scope resets the session counter", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([officialCard()]);
  mockSubmitFlashcardReview.mockResolvedValue({
    id: "s1",
    flashcard_id: "f1",
    suspended: false,
    ease_factor: 2.5,
    interval_days: 1,
    repetitions: 1,
    due_at: "2026-10-07T00:00:00Z",
    last_reviewed_at: "2026-10-06T00:00:00Z",
  });

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  fireEvent.press(await screen.findByText("What is a CDN?"));
  fireEvent.press(screen.getByText("Good"));
  await screen.findByText("Next review in 1 day.");

  fireEvent.press(screen.getByText("Official"));

  // The deck is re-keyed by scope, so a counter carried over from the
  // previous scope would report a position the new deck doesn't have.
  expect(await screen.findByText("Card 1 of 1")).toBeTruthy();
  expect(screen.queryByText("Next review in 1 day.")).toBeNull();
});

test("Again brings the card back later in the same session", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([
    officialCard(),
    officialCard({ id: "f2", front_text: "What is TTL?" }),
  ]);
  mockSubmitFlashcardReview.mockResolvedValue({
    id: "s1",
    flashcard_id: "f1",
    suspended: false,
    ease_factor: 2.3,
    interval_days: 1,
    repetitions: 0,
    due_at: "2026-10-08T00:00:00Z",
    last_reviewed_at: "2026-10-07T00:00:00Z",
  });

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  fireEvent.press(await screen.findByText("What is a CDN?"));
  fireEvent.press(screen.getByText("Again"));

  // The server scheduled it for tomorrow — its floor is a whole day — so
  // holding it client-side is what makes "Again" mean "again now".
  expect(await screen.findByText("You'll see this one again before you finish.")).toBeTruthy();
  expect(await screen.findByText("What is TTL?")).toBeTruthy();
  expect(screen.getByText("Card 1 of 2")).toBeTruthy();
});

test("an official card offers Retire to an admin, never Edit", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListDueFlashcards.mockResolvedValue([]);
  mockListFlashcards.mockResolvedValue([
    lessonCard({ is_mine: true, can_edit: false, can_delete: true, scope: "official" }),
  ]);

  renderScreen();
  await screen.findByText("Hello world");

  fireEvent.press(screen.getByText("Flashcards"));
  await openAllCards();

  expect(await screen.findByText("Retire")).toBeTruthy();
  expect(screen.queryByText("Edit")).toBeNull();
});

test("See in lesson paints a checked question's source and the back pill returns to Quizzes", async () => {
  mockGetDocument.mockResolvedValue(
    readyDocumentWithParagraph("Nitrates cause venodilation. This lowers preload."),
  );
  mockListQuestionBank.mockResolvedValue([
    {
      id: "q1",
      prompt: "Which drug lowers preload?",
      kind: "single",
      difficulty: "medium",
      points_possible: 4,
      document_id: "d1",
      options: [
        { id: "a", text: "Nitrates" },
        { id: "b", text: "Vasopressors" },
      ],
      tags: [],
    },
  ]);
  mockAnswerBankQuestion.mockResolvedValue({
    prompt: "Which drug lowers preload?",
    kind: "single",
    points_awarded: 4,
    points_possible: 4,
    outcome: "correct",
    explanation: null,
    source_quotes: ["This lowers preload."],
    options: [
      {
        id: "a",
        text: "Nitrates",
        in_key: true,
        selected: true,
        classified_correctly: true,
        rationale: null,
      },
      {
        id: "b",
        text: "Vasopressors",
        in_key: false,
        selected: false,
        classified_correctly: true,
        rationale: null,
      },
    ],
  });

  renderScreen();
  await screen.findByText(/Nitrates cause venodilation/);
  fireEvent.press(screen.getByText("Quizzes"));

  fireEvent.press(await screen.findByText("Nitrates"));
  expect(screen.queryByText("↗ See in lesson")).toBeNull();
  fireEvent.press(screen.getByText("Check answer"));

  fireEvent.press(await screen.findByText("↗ See in lesson"));
  expect((await screen.findByTestId("quiz-source")).props.children).toBe("This lowers preload.");

  fireEvent.press(screen.getByText("← Back to quizzes"));
  // The same question, still showing its answer.
  expect(await screen.findByText("Answers · correct — 4/4 points")).toBeTruthy();
  expect(screen.queryByText("← Back to quizzes")).toBeNull();
});

test("the cards view shows only the sentence holding the gap, on a card", async () => {
  mockGetDocument.mockResolvedValue(
    readyDocumentWithParagraph("Bones heal slowly. The femur is the longest bone. Rest helps."),
  );
  mockListDueClozeCards.mockResolvedValue([
    {
      id: "c1",
      document_id: "d1",
      block_index: 0,
      start_offset: 23,
      end_offset: 28,
      next_intervals: { again: 1, hard: 1, good: 1, easy: 1 },
    },
  ]);

  renderScreen();
  await screen.findByText(/Bones heal slowly/);
  fireEvent.press(screen.getByText("Review"));
  fireEvent.press(await screen.findByLabelText("Cards, one at a time"));

  const card = await screen.findByLabelText("Review card");
  expect(within(card).getByText(/is the longest bone\./)).toBeTruthy();
  expect(within(card).queryByText(/Bones heal slowly/)).toBeNull();
  expect(within(card).getByText("[ f____ ]")).toBeTruthy();

  fireEvent.press(screen.getByText("Back to the text"));
  expect(screen.queryByLabelText("Review card")).toBeNull();
});

function documentWithPdf() {
  return {
    ...readyDocumentWithParagraph("Hello world"),
    chapter: { id: "c1", title: "Chapter one", book_id: "b1" },
    lecture_pdf: {
      status: "ready",
      error_message: null,
      storage_path: "lectures/book.pdf",
      page_count: 3,
    },
  };
}

test("the back dot goes back to where the lesson was opened from", async () => {
  jest.mocked(router.canGoBack).mockReturnValue(true);
  mockGetDocument.mockResolvedValue(documentWithPdf());

  renderScreen();
  fireEvent.press(await screen.findByLabelText("Back to the library"));

  expect(router.back).toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
});

test("opened from a link, the back dot goes to the lesson's book", async () => {
  jest.mocked(router.canGoBack).mockReturnValue(false);
  mockGetDocument.mockResolvedValue(documentWithPdf());

  renderScreen();
  fireEvent.press(await screen.findByLabelText("Back to the library"));

  // The book page: the mobile library has no chapter route.
  expect(router.navigate).toHaveBeenCalledWith("/learn/library/b1");
});

test("highlights stay painted while a marker is picked up", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockListAnnotations.mockResolvedValue([
    {
      id: "a1",
      document_version_id: "v1",
      type: "highlight",
      block_index: 0,
      start_offset: 0,
      end_offset: 5,
      note_text: null,
      color: "yellow",
      created_at: "2026-01-01",
    },
  ]);

  renderScreen();
  await screen.findByText("Hello");
  fireEvent.press(screen.getByLabelText("Highlight — blue"));

  const marked = within(await screen.findByTestId("markable-text-0")).getByText("Hello");
  expect(marked.props.style).toEqual(
    expect.arrayContaining([{ backgroundColor: lightColors.highlight0 }]),
  );
  // And the hint is pinned on screen, not at the top of the text.
  expect(screen.getByText("Press and hold, then drag across the text to mark it.")).toBeTruthy();
});

test("in the PDF view the same tools are in the tool notch, plus the pen", async () => {
  mockGetDocument.mockResolvedValue(documentWithPdf());

  renderScreen();
  await screen.findByText("Hello world");
  // The pen draws over the text too: it is a fixed sheet now.
  expect(screen.getByLabelText("Pen")).toBeTruthy();

  fireEvent.press(screen.getByText("PDF"));
  fireEvent.press(await screen.findByLabelText("Highlight — green"));
  expect(screen.getByTestId("pdf-tool").props.children).toBe("highlight:green");

  fireEvent.press(screen.getByLabelText("Pen"));
  expect(screen.getByTestId("pdf-tool").props.children).toBe("pen:#1D1F23");
  // With the pen up, a swatch changes the pen's colour instead.
  fireEvent.press(screen.getByLabelText("Highlight — red"));
  expect(screen.getByTestId("pdf-tool").props.children).toBe("pen:#D93636");

  fireEvent.press(screen.getByLabelText("Eraser"));
  expect(screen.getByTestId("pdf-tool").props.children).toBe("eraser:");
});

test("iOS's back-swipe stands down while a tool is in hand", async () => {
  // The ink canvas covers the page's left writing margin, which is where
  // that gesture lives, and a native recogniser beats a JS responder: a
  // stroke started there was cancelled and discarded, so drawing only
  // worked if the first movement was vertical.
  mockGetDocument.mockResolvedValue(documentWithPdf());

  renderScreen();
  await screen.findByText("Hello world");
  expect(screen.getByTestId("screen-gesture-enabled").props.children).toBe("true");

  fireEvent.press(screen.getByText("PDF"));
  fireEvent.press(await screen.findByLabelText("Pen"));
  expect(screen.getByTestId("screen-gesture-enabled").props.children).toBe("false");

  // Put it down and the swipe is back.
  fireEvent.press(screen.getByLabelText("Pen"));
  expect(screen.getByTestId("screen-gesture-enabled").props.children).toBe("true");
});

test("the contents show the whole chapter: its title and every lesson", async () => {
  mockGetDocument.mockResolvedValue({
    ...readyDocumentWithParagraph("Hello world"),
    chapter: { id: "c1", book_id: "b1", title: "Chapter One" },
  });
  const node = (id: string, title: string) => ({
    id,
    title,
    question_count: 0,
    answered_count: 0,
    correct_count: 0,
    partial_count: 0,
    incorrect_count: 0,
    points_awarded: 0,
    points_possible: 0,
    eligible_lesson_count: 0,
    completed_lesson_count: 0,
  });
  mockGetQuestionBankTree.mockResolvedValue({
    books: [
      {
        ...node("b1", "Book"),
        chapters: [
          {
            ...node("c1", "Chapter One"),
            lessons: [
              node("d1", "Intro to Systems"),
              node("d2", "Second lesson"),
              node("d3", "Third lesson"),
            ],
          },
          {
            ...node("c2", "Chapter Two"),
            lessons: [node("d4", "Elsewhere")],
          },
        ],
      },
    ],
    uncategorized_lessons: [],
  });

  renderScreen();
  await screen.findByText("Hello world");
  fireEvent.press(screen.getByLabelText("Contents"));

  // The chapter's title heads the contents (the breadcrumb names it too).
  await waitFor(() => expect(screen.getAllByText("Chapter One")).toHaveLength(2));
  expect(
    await screen.findByRole("button", { name: "Intro to Systems", selected: true }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Second lesson", selected: false })).toBeTruthy();
  expect(screen.getByText("Third lesson")).toBeTruthy();
  expect(screen.queryByText("Elsewhere")).toBeNull();

  // Any lesson in the chapter opens.
  fireEvent.press(screen.getByText("Third lesson"));
  // And the drawer closes behind it: on a phone it covers the lesson it
  // would otherwise be hiding.
  expect(router.push).toHaveBeenCalledWith("/learn/d3");
  await waitFor(() => expect(screen.getAllByText("Chapter One")).toHaveLength(1));
});

test("the eraser is sized the way the pen is", async () => {
  mockGetDocument.mockResolvedValue({
    ...readyDocumentWithParagraph("Hello world"),
    lecture_pdf: {
      status: "ready",
      error_message: null,
      storage_path: "lectures/book.pdf",
      page_count: 12,
    },
  });

  renderScreen();
  await screen.findByText("Hello world");
  fireEvent.press(screen.getByText("PDF"));
  await screen.findByTestId("pdf-reader");

  // Nothing while it is put down -- the sizes belong to the tool in hand, and
  // that is also what keeps the notch from carrying six of them at once.
  expect(screen.queryByLabelText("Eraser size — medium")).toBeNull();

  fireEvent.press(screen.getByLabelText("Eraser"));
  expect(await screen.findByLabelText("Eraser size — medium")).toBeTruthy();
  // The pen's are not offered beside them.
  expect(screen.queryByLabelText("Pen size — medium")).toBeNull();

  fireEvent.press(screen.getByLabelText("Eraser size — thick"));
  expect(await screen.findByLabelText("Eraser size — thick")).toBeTruthy();
});

test("the tool notch stays reachable with the pen in hand", async () => {
  // Fourteen buttons at 34pt apiece ran past the bottom of the screen, and
  // the bottom tab bar sits over that -- so the last of them (the rule and
  // Aa) could be neither seen nor tapped. The notch is capped and scrolls.
  mockGetDocument.mockResolvedValue({
    ...readyDocumentWithParagraph("Hello world"),
    lecture_pdf: {
      status: "ready",
      error_message: null,
      storage_path: "lectures/book.pdf",
      page_count: 12,
    },
  });

  renderScreen();
  await screen.findByText("Hello world");
  fireEvent.press(screen.getByText("PDF"));
  await screen.findByTestId("pdf-reader");

  // The pen adds its three nib sizes, which is what tipped it over.
  fireEvent.press(screen.getByLabelText("Pen"));
  expect(await screen.findByLabelText("Pen size — medium")).toBeTruthy();

  const flatten = (style: unknown): Record<string, unknown> =>
    Object.assign({}, ...[style].flat(5).filter(Boolean));
  const notch = flatten(screen.getByLabelText("Lesson tools").props.style);
  // Capped well clear of the bottom: 30% down plus 58% tall leaves room for
  // the tab bar and the safe area below it.
  expect(notch.maxHeight).toBe("58%");
  expect(notch.top).toBe("30%");

  // A PDF page has no type to resize, so Aa is not offered over there --
  // it used to render and do nothing at all.
  expect(screen.queryByLabelText("Text size")).toBeNull();

  // Nor over the Text view: that is a sheet you draw on too, sized by a
  // pinch, so resizing its type would move every drawing.
  fireEvent.press(screen.getByText("Text"));
  await screen.findByText("Hello world");
  expect(screen.queryByLabelText("Text size")).toBeNull();
});

test("the pen draws on the Text sheet, and the stroke is saved against its paragraph", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();
  await screen.findByText("Hello world");
  fireEvent.press(screen.getByLabelText("Pen"));
  // Drawing, not scrolling.
  expect(screen.getByTestId("lesson-scroll").props.scrollEnabled).toBe(false);

  fireEvent(screen.getByTestId("sheet-block-0"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 48 } },
  });
  const surface = screen.getByTestId("text-ink-surface");
  const left = sheetLeft();
  const at = (x: number, y: number) => ({
    locationX: left + x,
    locationY: y,
    pageX: x,
    pageY: y,
    touches: [{}],
  });
  fireEvent(surface, "responderGrant", { nativeEvent: at(10, 10) });
  fireEvent(surface, "responderMove", { nativeEvent: at(60, 14) });
  fireEvent(surface, "responderRelease", { nativeEvent: at(60, 14) });

  await waitFor(() => expect(mockUpdateTextInk).toHaveBeenCalledTimes(1));
  const [, body] = mockUpdateTextInk.mock.calls[0]!;
  expect(body.strokes).toHaveLength(1);
  expect(body.strokes[0].block_index).toBe(0);
  expect(body.strokes[0].points).toHaveLength(2);

  // And undo takes it back off.
  fireEvent.press(screen.getByLabelText("Undo"));
  await waitFor(() => expect(mockUpdateTextInk).toHaveBeenLastCalledWith("d1", { strokes: [] }));
});

test("the eraser rubs out a stroke on the Text sheet", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockGetTextInk.mockResolvedValue({
    strokes: [
      {
        block_index: 0,
        color: "#1E7FE0",
        width: 0.005,
        points: [
          { x: 0.1, y: 0.02, pressure: null },
          { x: 0.3, y: 0.02, pressure: null },
        ],
      },
    ],
  });

  renderScreen();
  await screen.findByText("Hello world");
  fireEvent(screen.getByTestId("sheet-block-0"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 48 } },
  });
  await waitFor(() => expect(screen.getAllByTestId("skia-path")).toHaveLength(1));

  fireEvent.press(screen.getByLabelText("Eraser"));
  const surface = screen.getByTestId("text-ink-surface");
  const scale = Number(screen.getByTestId("text-sheet").props.style.width) / 420;
  // On the stroke: 20% of the sheet across, 0.02 of its width down.
  const at = {
    locationX: sheetLeft() + 84 * scale,
    locationY: 8.4 * scale,
    pageX: 0,
    pageY: 0,
    touches: [{}],
  };
  fireEvent(surface, "responderGrant", { nativeEvent: at });
  fireEvent(surface, "responderRelease", { nativeEvent: at });

  await waitFor(() => expect(mockUpdateTextInk).toHaveBeenCalledWith("d1", { strokes: [] }));
  expect(screen.queryAllByTestId("skia-path")).toHaveLength(0);
});

test("a lesson in the active plan can be marked studied at its end", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  mockGetActiveLearningPlan.mockResolvedValue({
    today: "2026-10-12",
    plan: {
      id: "p1",
      name: null,
      books: [{ id: "b1", title: "Psychology" }],
      today: "2026-10-12",
      done_count: 0,
      days: [
        {
          date: "2026-10-12",
          minutes: 20,
          lessons: [
            {
              document_id: "d1",
              title: "Intro to Systems",
              book_id: "b1",
              book_title: "Psychology",
              chapter_id: null,
              chapter_title: null,
              estimated_minutes: 20,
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
  await screen.findByText("Hello world");

  fireEvent.press(await screen.findByRole("button", { name: "Mark as studied" }));

  await waitFor(() => expect(mockSetPlanLessonDone).toHaveBeenCalledWith("p1", "d1", true));
  expect(await screen.findByText("✓ Studied")).toBeTruthy();
});

test("the end of a lesson links the previous and next lessons in book order", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
  const lesson = (id: string, title: string) => ({ id, title, question_count: 0 });
  mockGetQuestionBankTree.mockResolvedValue({
    books: [
      {
        id: "b1",
        title: "Book",
        chapters: [
          {
            id: "c1",
            title: "One",
            lessons: [lesson("d0", "Before")],
          },
          {
            id: "c2",
            title: "Two",
            lessons: [lesson("d1", "This one"), lesson("d2", "After")],
          },
        ],
      },
    ],
    uncategorized_lessons: [],
  });

  renderScreen();

  fireEvent.press(await screen.findByLabelText("Next lesson: After"));
  expect(router.push).toHaveBeenCalledWith("/learn/d2");
  fireEvent.press(screen.getByLabelText("Previous lesson: Before"));
  expect(router.push).toHaveBeenCalledWith("/learn/d0");
});

test("a lesson in no book has no previous / next buttons", async () => {
  mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));

  renderScreen();

  expect(await screen.findByText("Hello world")).toBeTruthy();
  await waitFor(() => expect(mockGetQuestionBankTree).toHaveBeenCalled());
  expect(screen.queryByText("Next lesson")).toBeNull();
  expect(screen.queryByText("Previous lesson")).toBeNull();
});

describe("explanations", () => {
  function explanation(overrides: Record<string, unknown> = {}) {
    return {
      id: "e1",
      document_id: "d1",
      section_id: null,
      block_index: 0,
      char_offset: 6,
      body: "**Venodilation** lowers preload.",
      created_at: "2026-01-01",
      updated_at: "2026-01-01",
      ...overrides,
    };
  }

  /** Lays the paragraph out one character per line, and puts it on the sheet. */
  function layOut(text: string) {
    fireEvent(screen.getByTestId("paragraph-text-0"), "textLayout", {
      nativeEvent: {
        lines: [...text].map((ch, i) => ({ text: ch, x: 0, y: i * 20, width: 10, height: 20 })),
      },
    });
    fireEvent(screen.getByTestId("sheet-block-0"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height: text.length * 20 } },
    });
  }

  test("a learner opens one from its bulb, under its line", async () => {
    mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
    mockListExplanations.mockResolvedValue([explanation()]);
    renderScreen();
    await screen.findByTestId("paragraph-text-0");
    layOut("Hello world");

    const bulb = await screen.findByTestId("bulb-0:6");
    expect(screen.queryByText("Venodilation")).toBeNull();
    fireEvent.press(bulb);

    const panel = await screen.findByTestId("explanation-panel-0:6");
    expect(within(panel).getByText("Venodilation")).toBeTruthy();
    expect(within(panel).queryByLabelText("Edit explanation")).toBeNull();

    fireEvent.press(bulb);
    await waitFor(() => expect(screen.queryByTestId("explanation-panel-0:6")).toBeNull());
  });

  test("an admin adds one under the line they tap", async () => {
    mockGetMe.mockResolvedValue({ id: "a1", email: "a@example.com", role: "admin" });
    mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
    renderScreen();
    await screen.findByTestId("paragraph-text-0");
    layOut("Hello world");

    fireEvent.press(await screen.findByLabelText("Add explanation"));
    fireEvent.press(screen.getByTestId("paragraph-0"), {
      nativeEvent: { locationX: 5, locationY: 6 * 20 + 10 },
    });

    fireEvent.changeText(
      await screen.findByPlaceholderText(/Write the explanation/),
      "Because of the **heart**.",
    );
    fireEvent.press(screen.getByLabelText("Save"));

    await waitFor(() =>
      expect(mockCreateExplanation).toHaveBeenCalledWith("d1", {
        block_index: 0,
        char_offset: 6,
        body: "Because of the **heart**.",
      }),
    );
  });

  test("a learner sees no explanation tool", async () => {
    mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
    renderScreen();
    await screen.findByTestId("paragraph-text-0");
    expect(screen.queryByLabelText("Add explanation")).toBeNull();
  });

  /** Opens the explanation under line 6 and gives its panel a height. */
  async function openPanel(heightInSheetUnits: number) {
    mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
    mockListExplanations.mockResolvedValue([explanation()]);
    renderScreen();
    await screen.findByTestId("paragraph-text-0");
    layOut("Hello world");
    fireEvent.press(await screen.findByTestId("bulb-0:6"));
    const scale = screen.getByTestId("text-sheet").props.style.width / 420;
    fireEvent(await screen.findByTestId("explanation-panel-0:6"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height: heightInSheetUnits * scale } },
    });
    return scale;
  }

  test("an open explanation stays open while a tool is in hand", async () => {
    await openPanel(60);
    fireEvent.press(screen.getByLabelText("Pen"));
    expect(screen.getByTestId("explanation-panel-0:6")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Highlight — yellow"));
    expect(screen.getByTestId("explanation-panel-0:6")).toBeTruthy();
  });

  test("a line drawn across an open explanation keeps only the pieces off it", async () => {
    // The panel hangs under line 6 (at 7 × 24 = 168) and, with its margins,
    // is 72 high: 168 to 240 on the sheet.
    const scale = await openPanel(60);
    fireEvent.press(screen.getByLabelText("Pen"));
    const surface = screen.getByTestId("text-ink-surface");
    const left = sheetLeft();
    const at = (y: number) => ({
      locationX: left + 20 * scale,
      locationY: y * scale,
      pageX: 20 * scale,
      pageY: y * scale,
      touches: [{}],
    });
    fireEvent(surface, "responderGrant", { nativeEvent: at(100) });
    fireEvent(surface, "responderMove", { nativeEvent: at(200) });
    fireEvent(surface, "responderMove", { nativeEvent: at(260) });
    fireEvent(surface, "responderRelease", { nativeEvent: at(260) });

    await waitFor(() => expect(mockUpdateTextInk).toHaveBeenCalledTimes(1));
    const [, body] = mockUpdateTextInk.mock.calls[0]!;
    // Above the panel, and below it -- stored as if the panel were closed.
    expect(
      body.strokes.map((stroke: { points: { y: number }[] }) =>
        stroke.points.map((p) => Math.round(p.y * 420)),
      ),
    ).toEqual([[100], [260 - 72]]);
  });

  test("a line can start beside the text, in the margin", async () => {
    mockGetDocument.mockResolvedValue(readyDocumentWithParagraph("Hello world"));
    renderScreen();
    await screen.findByTestId("paragraph-text-0");
    layOut("Hello world");
    fireEvent.press(screen.getByLabelText("Pen"));
    const left = sheetLeft();
    expect(left).toBeGreaterThan(20);
    const surface = screen.getByTestId("text-ink-surface");
    const at = (x: number) => ({ locationX: x, locationY: 30, pageX: x, pageY: 30, touches: [{}] });
    // From the margin left of the sheet onto the text.
    fireEvent(surface, "responderGrant", { nativeEvent: at(left - 20) });
    fireEvent(surface, "responderMove", { nativeEvent: at(left + 40) });
    fireEvent(surface, "responderRelease", { nativeEvent: at(left + 40) });

    await waitFor(() => expect(mockUpdateTextInk).toHaveBeenCalledTimes(1));
    const [, body] = mockUpdateTextInk.mock.calls[0]!;
    expect(body.strokes).toHaveLength(1);
    expect(body.strokes[0].points[0].x).toBeLessThan(0);
  });
});
