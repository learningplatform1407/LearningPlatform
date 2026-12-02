import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  ApiClientError,
  computeLessonCompletionPercent,
  computeProfileBadges,
  createApiClient,
} from "./index";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function noContentResponse(): Response {
  return new Response(null, { status: 204 });
}

function lastCall(fetchMock: ReturnType<typeof vi.fn>): [string, RequestInit] {
  const call = fetchMock.mock.calls.at(-1);
  if (!call) throw new Error("fetch was never called");
  return call as [string, RequestInit];
}

describe("createApiClient", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  function client(token: string | null = "test-token") {
    return createApiClient({ baseUrl: "http://api.test", getAccessToken: async () => token });
  }

  test("getMe sends a bearer token and parses the JSON body", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "u1", email: "a@b.com" }));

    const result = await client().getMe();

    expect(result).toEqual({ id: "u1", email: "a@b.com" });
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/me");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  });

  test("omits the Authorization header when there's no access token", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));

    await client(null).getMe();

    const [, init] = lastCall(fetchMock);
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  test("throws ApiClientError with status and body from a non-ok response", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: "forbidden", message: "Admin access required" }, 403),
    );

    const error = await client()
      .listDocuments()
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({
      status: 403,
      body: { code: "forbidden", message: "Admin access required" },
    });
  });

  test("listDocuments hits GET /v1/documents", async () => {
    const summaries = [{ id: "d1", title: "Lecture 1", created_at: "2026-01-01", status: "ready" }];
    fetchMock.mockResolvedValueOnce(jsonResponse(summaries));

    const result = await client().listDocuments();

    expect(result).toEqual(summaries);
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("getDocument hits GET /v1/documents/{id}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "d1" }));

    await client().getDocument("d1");

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1");
  });

  test("listDocuments hits GET /v1/documents?sub_chapter_id={id} when a sub-chapter is given", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listDocuments("sc1");

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents?sub_chapter_id=sc1");
  });

  test("listDocuments passes through the 'none' sentinel for the Uncategorized bucket", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listDocuments("none");

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents?sub_chapter_id=none");
  });

  test("requestDocumentUploadUrl POSTs the file metadata", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ storage_path: "x.pdf", token: "tok" }));

    const result = await client().requestDocumentUploadUrl({
      filename: "lecture.pdf",
      mime_type: "application/pdf",
      size_bytes: 1234,
    });

    expect(result).toEqual({ storage_path: "x.pdf", token: "tok" });
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/upload-url");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      filename: "lecture.pdf",
      mime_type: "application/pdf",
      size_bytes: 1234,
    });
  });

  test("createDocument POSTs to /v1/documents", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "d1", title: "Lecture 1" }));

    await client().createDocument({
      title: "Lecture 1",
      storage_path: "x.pdf",
      mime_type: "application/pdf",
      size_bytes: 1234,
      checksum: "abc",
    });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents");
    expect(init.method).toBe("POST");
  });

  test("listAnnotations hits GET /v1/documents/{id}/annotations", async () => {
    const annotations = [{ id: "a1", type: "highlight", block_index: 0 }];
    fetchMock.mockResolvedValueOnce(jsonResponse(annotations));

    const result = await client().listAnnotations("d1");

    expect(result).toEqual(annotations);
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/annotations");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("createAnnotation POSTs to /v1/documents/{id}/annotations", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "a1", type: "margin_note" }));

    await client().createAnnotation("d1", {
      type: "margin_note",
      block_index: 2,
      note_text: "Check this later",
    });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/annotations");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      type: "margin_note",
      block_index: 2,
      note_text: "Check this later",
    });
  });

  test("updateAnnotation PATCHes only the fields given", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "a1", type: "margin_note" }));

    await client().updateAnnotation("d1", "a1", { note_text: "Edited" });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/annotations/a1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ note_text: "Edited" });
  });

  test("favouriteQuestion PUTs and unfavouriteQuestion DELETEs the same path", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client().favouriteQuestion("q1");
    expect(lastCall(fetchMock)[0]).toBe("http://api.test/v1/question-bank/q1/favourite");
    expect(lastCall(fetchMock)[1].method).toBe("PUT");

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await client().unfavouriteQuestion("q1");
    expect(lastCall(fetchMock)[1].method).toBe("DELETE");
  });

  test("deleteAnnotation DELETEs to /v1/documents/{id}/annotations/{annotationId}", async () => {
    fetchMock.mockResolvedValueOnce(noContentResponse());

    const result = await client().deleteAnnotation("d1", "a1");

    expect(result).toBeUndefined();
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/annotations/a1");
    expect(init.method).toBe("DELETE");
  });

  test("listChapters hits GET /v1/books/{id}/chapters", async () => {
    const chapters = [
      { id: "c1", book_id: "b1", title: "Intro", order_index: 0, sub_chapter_count: 2 },
    ];
    fetchMock.mockResolvedValueOnce(jsonResponse(chapters));

    const result = await client().listChapters("b1");

    expect(result).toEqual(chapters);
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/books/b1/chapters");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("createChapter POSTs to /v1/books/{id}/chapters", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "c1", title: "Intro" }));

    await client().createChapter("b1", { title: "Intro" });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/books/b1/chapters");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ title: "Intro" });
  });

  test("listBooks hits GET /v1/books", async () => {
    const books = [{ id: "b1", title: "Main Library", order_index: 0, chapter_count: 1 }];
    fetchMock.mockResolvedValueOnce(jsonResponse(books));

    const result = await client().listBooks();

    expect(result).toEqual(books);
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/books");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("createBook POSTs to /v1/books", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "b1", title: "Main Library" }));

    await client().createBook({ title: "Main Library" });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/books");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ title: "Main Library" });
  });

  test("listRecentLessons hits GET /v1/me/recent-lessons", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listRecentLessons();

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/me/recent-lessons");
  });

  test("listRecentLessons passes a limit through as a query param", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listRecentLessons(3);

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/me/recent-lessons?limit=3");
  });

  test("getReviewSummary hits GET /v1/me/review-summary", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ books: [], uncategorized_lessons: [] }));

    const result = await client().getReviewSummary();

    expect(result).toEqual({ books: [], uncategorized_lessons: [] });
    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/me/review-summary");
  });

  test("listSubChapters hits GET /v1/chapters/{id}/sub-chapters", async () => {
    const subChapters = [
      { id: "sc1", chapter_id: "c1", title: "Sub A", order_index: 0, lesson_count: 1 },
    ];
    fetchMock.mockResolvedValueOnce(jsonResponse(subChapters));

    const result = await client().listSubChapters("c1");

    expect(result).toEqual(subChapters);
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/chapters/c1/sub-chapters");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("createSubChapter POSTs to /v1/chapters/{id}/sub-chapters", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "sc1", title: "Sub A" }));

    await client().createSubChapter("c1", { title: "Sub A" });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/chapters/c1/sub-chapters");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ title: "Sub A" });
  });

  test("listFlashcards hits GET /v1/documents/{id}/flashcards", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    const result = await client().listFlashcards("d1");

    expect(result).toEqual([]);
    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/flashcards");
  });

  test("listFlashcards passes the scope filter through", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listFlashcards("d1", "personal");

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/flashcards?scope=personal");
  });

  test("listDueFlashcards hits GET /v1/documents/{id}/flashcards/due", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    const result = await client().listDueFlashcards("d1");

    expect(result).toEqual([]);
    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/flashcards/due");
  });

  test("listDueFlashcards serializes scope and limit", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listDueFlashcards("d1", { scope: "official", limit: 5 });

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/flashcards/due?scope=official&limit=5");
  });

  test("createFlashcard POSTs to /v1/documents/{id}/flashcards", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "f1" }));

    await client().createFlashcard("d1", { front_text: "Q", back_text: "A" });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/flashcards");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ front_text: "Q", back_text: "A" });
  });

  test("updateFlashcard PATCHes /v1/flashcards/{id}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "f1" }));

    await client().updateFlashcard("f1", { back_text: "Better" });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/flashcards/f1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ back_text: "Better" });
  });

  test("deleteFlashcard DELETEs /v1/flashcards/{id}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(null));

    await client().deleteFlashcard("f1");

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/flashcards/f1");
    expect(init.method).toBe("DELETE");
  });

  test("getDailyQuestion hits GET /v1/daily-question", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ for_date: "2026-10-13", server_today: "2026-10-13", attempt: null }),
    );

    const result = await client().getDailyQuestion();

    expect(result).toMatchObject({ for_date: "2026-10-13" });
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/daily-question");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("getDailyQuestionCalendar passes the range through", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ server_today: "2026-10-13", days: [] }));

    await client().getDailyQuestionCalendar({ start: "2026-10-01", end: "2026-10-31" });

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/daily-question/calendar?start=2026-10-01&end=2026-10-31");
  });

  test("getDailyQuestionForDate hits GET /v1/daily-question/{date}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ for_date: "2026-10-12" }));

    await client().getDailyQuestionForDate("2026-10-12");

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/daily-question/2026-10-12");
  });

  test("answerDailyQuestion POSTs the token and selection, with no date in the path", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ for_date: "2026-10-13" }));

    await client().answerDailyQuestion("q1", ["a"]);

    const [url, init] = lastCall(fetchMock);
    // No date segment: the day answered is always the server's today, and a
    // stale question_id is what surfaces a rollover.
    expect(url).toBe("http://api.test/v1/daily-question/answer");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      question_id: "q1",
      selected_option_ids: ["a"],
    });
  });

  test("getDailyQuestionAdmin hits GET /v1/admin/daily-question", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ server_today: "2026-10-13", days: [] }));

    await client().getDailyQuestionAdmin();

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/admin/daily-question");
  });

  test("setDailyQuestion PUTs, and null means redraw", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ for_date: "2026-10-14" }));

    await client().setDailyQuestion("2026-10-14", null);

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/admin/daily-question/2026-10-14");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ question_id: null });
  });

  test("listFeed hits GET /v1/feed with no query string by default", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([{ id: "p1", title: "Hello" }]));

    const result = await client().listFeed();

    expect(result).toEqual([{ id: "p1", title: "Hello" }]);
    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/feed");
  });

  test("listFeed passes limit and offset through", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listFeed({ limit: 10, offset: 20 });

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/feed?limit=10&offset=20");
  });

  test("createFeedPost POSTs to /v1/feed", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "p1" }));

    await client().createFeedPost({ title: "Exam dates", body: "Portal.", category: "news" });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/feed");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      title: "Exam dates",
      body: "Portal.",
      category: "news",
    });
  });

  test("updateFeedPost PATCHes /v1/feed/{id} and can clear the image", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "p1" }));

    await client().updateFeedPost("p1", { image_path: null });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/feed/p1");
    expect(init.method).toBe("PATCH");
    // Explicit null, not an omitted key: the server reads this as "remove the
    // picture" rather than "leave it alone".
    expect(JSON.parse(init.body as string)).toEqual({ image_path: null });
  });

  test("deleteFeedPost DELETEs /v1/feed/{id}", async () => {
    fetchMock.mockResolvedValueOnce(noContentResponse());

    await client().deleteFeedPost("p1");

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/feed/p1");
    expect(init.method).toBe("DELETE");
  });

  test("requestFeedImageUploadUrl POSTs to /v1/feed/image-upload-url", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ storage_path: "feed/abc.jpg", token: "signed" }),
    );

    const result = await client().requestFeedImageUploadUrl({
      mime_type: "image/jpeg",
      size_bytes: 1024,
    });

    expect(result).toEqual({ storage_path: "feed/abc.jpg", token: "signed" });
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/feed/image-upload-url");
    expect(init.method).toBe("POST");
  });

  test("submitFlashcardReview POSTs the rating to /v1/flashcards/{id}/review", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: "s1", flashcard_id: "f1", ease_factor: 2.5, interval_days: 1 }),
    );

    await client().submitFlashcardReview("f1", "good");

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/flashcards/f1/review");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ rating: "good" });
  });

  test("setFlashcardSuspension PUTs the flag to /v1/flashcards/{id}/suspension", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: "s1", flashcard_id: "f1", suspended: true, interval_days: 6 }),
    );

    await client().setFlashcardSuspension("f1", true);

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/flashcards/f1/suspension");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ suspended: true });
  });

  test("setFlashcardSuspension can put a card back in", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: "s1", flashcard_id: "f1", suspended: false, interval_days: 6 }),
    );

    await client().setFlashcardSuspension("f1", false);

    const [, init] = lastCall(fetchMock);
    expect(JSON.parse(init.body as string)).toEqual({ suspended: false });
  });

  test("getFlashcardSummary hits GET /v1/me/flashcard-summary", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ books: [], uncategorized_lessons: [] }));

    const result = await client().getFlashcardSummary();

    expect(result).toEqual({ books: [], uncategorized_lessons: [] });
    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/me/flashcard-summary");
  });

  test("importFlashcards carries dry_run in the query string", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ created: 1, updated: 0, skipped: 0, errors: [] }),
    );

    await client().importFlashcards({ flashcards: [] }, true);

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/flashcards/import?dry_run=true");
    expect(init.method).toBe("POST");
  });

  test("listClozeCards hits GET /v1/documents/{id}/cloze-cards", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    const result = await client().listClozeCards("d1");

    expect(result).toEqual([]);
    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/cloze-cards");
  });

  test("listDueClozeCards hits GET /v1/documents/{id}/cloze-cards/due", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    const result = await client().listDueClozeCards("d1");

    expect(result).toEqual([]);
    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/cloze-cards/due");
  });

  test("submitClozeReview POSTs the rating to /v1/documents/{id}/cloze-cards/{cardId}/review", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: "s1", cloze_card_id: "c1", ease_factor: 2.5, interval_days: 1 }),
    );

    await client().submitClozeReview("d1", "c1", "good");

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/documents/d1/cloze-cards/c1/review");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ rating: "good" });
  });

  test("listNotebookEntries hits GET /v1/notebook-entries", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listNotebookEntries();

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/notebook-entries");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("createNotebookEntry POSTs to /v1/notebook-entries", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: "n1", type: "text", content: "Idea", strokes: null }),
    );

    await client().createNotebookEntry({ type: "text", content: "Idea" });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/notebook-entries");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ type: "text", content: "Idea" });
  });

  test("createNotebookEntry POSTs a drawing with stroke data", async () => {
    const strokes = [{ color: "#000", width: 0.01, points: [{ x: 0.1, y: 0.1, pressure: 0.5 }] }];
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: "n2", type: "drawing", content: null, strokes }),
    );

    await client().createNotebookEntry({ type: "drawing", strokes });

    const [, init] = lastCall(fetchMock);
    expect(JSON.parse(init.body as string)).toEqual({ type: "drawing", strokes });
  });

  test("updateNotebookEntry PUTs to /v1/notebook-entries/{id}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "n1", content: "Revised" }));

    await client().updateNotebookEntry("n1", { content: "Revised" });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/notebook-entries/n1");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ content: "Revised" });
  });

  test("deleteNotebookEntry DELETEs to /v1/notebook-entries/{id}", async () => {
    fetchMock.mockResolvedValueOnce(noContentResponse());

    const result = await client().deleteNotebookEntry("n1");

    expect(result).toBeUndefined();
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/notebook-entries/n1");
    expect(init.method).toBe("DELETE");
  });

  test("listQuestions hits GET /v1/questions with no query string by default", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listQuestions();

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/questions");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("listQuestions encodes filters as query params", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listQuestions({ status: "published", tagId: "t1", limit: 10, offset: 20 });

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/questions?status=published&tag_id=t1&limit=10&offset=20");
  });

  test("createQuestion POSTs to /v1/questions", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "q1" }));

    await client().createQuestion({
      prompt: "x",
      kind: "single",
      scoring_scheme: "single_4",
      options: [{ id: "a", text: "x" }],
      correct_option_ids: ["a"],
    });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/questions");
    expect(init.method).toBe("POST");
  });

  test("getQuestion hits GET /v1/questions/{id}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "q1" }));

    await client().getQuestion("q1");

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/questions/q1");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("updateQuestion PATCHes to /v1/questions/{id}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "q1" }));

    await client().updateQuestion("q1", { explanation: "Because venodilation." });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/questions/q1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ explanation: "Because venodilation." });
  });

  test("archiveQuestion DELETEs to /v1/questions/{id}", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ id: "q1", status: "archived" }));

    const result = await client().archiveQuestion("q1");

    expect(result).toEqual({ id: "q1", status: "archived" });
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/questions/q1");
    expect(init.method).toBe("DELETE");
  });

  test("importQuestions POSTs to /v1/questions/import without dry_run by default", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ created: 1, updated: 0, skipped: 0, errors: [] }),
    );

    await client().importQuestions({ questions: [] });

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/questions/import");
    expect(init.method).toBe("POST");
  });

  test("importQuestions appends ?dry_run=true when requested", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ created: 1, updated: 0, skipped: 0, errors: [] }),
    );

    await client().importQuestions({ questions: [] }, true);

    const [url] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/questions/import?dry_run=true");
  });

  test("listTags hits GET /v1/tags", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse([]));

    await client().listTags();

    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/tags");
    expect(init.method ?? "GET").toBe("GET");
  });

  test("getActiveLearningPlan passes through today and a null plan", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ today: "2026-10-12", plan: null }));

    expect(await client().getActiveLearningPlan()).toEqual({ today: "2026-10-12", plan: null });
    expect(lastCall(fetchMock)[0]).toBe("http://api.test/v1/learning-plans/active");
  });

  test("setPlanLessonDone ticks with PUT and unticks with DELETE", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({})).mockResolvedValueOnce(jsonResponse({}));

    await client().setPlanLessonDone("p1", "d1", true);
    const [url, init] = lastCall(fetchMock);
    expect(url).toBe("http://api.test/v1/learning-plans/p1/lessons/d1/done");
    expect(init.method).toBe("PUT");

    await client().setPlanLessonDone("p1", "d1", false);
    expect(lastCall(fetchMock)[1].method).toBe("DELETE");
  });
});

describe("computeLessonCompletionPercent", () => {
  test("returns null when nothing in the subtree is eligible", () => {
    expect(
      computeLessonCompletionPercent({ eligible_lesson_count: 0, completed_lesson_count: 0 }),
    ).toBeNull();
  });

  test("a single completed lesson is 100", () => {
    expect(
      computeLessonCompletionPercent({ eligible_lesson_count: 1, completed_lesson_count: 1 }),
    ).toBe(100);
  });

  test("a single incomplete lesson is 0, not null — it is eligible, just not done", () => {
    expect(
      computeLessonCompletionPercent({ eligible_lesson_count: 1, completed_lesson_count: 0 }),
    ).toBe(0);
  });

  test("a container node divides completed by eligible", () => {
    expect(
      computeLessonCompletionPercent({ eligible_lesson_count: 4, completed_lesson_count: 3 }),
    ).toBe(75);
  });
});

describe("computeProfileBadges", () => {
  const ZERO_STATE = {
    current_streak_days: 0,
    longest_streak_days: 0,
    lessons_completed: 0,
    lessons_eligible: 0,
    exams_completed: 0,
    exam_average_score_percent: null,
    questions_attempted: 0,
    questions_answered_lifetime: 0,
    question_accuracy_percent: null,
  };

  test("a brand-new user has only the joined badge earned", () => {
    const badges = computeProfileBadges(ZERO_STATE);
    const earned = badges.filter((badge) => badge.earned).map((badge) => badge.id);
    expect(earned).toEqual(["joined"]);
  });

  test("every badge earns once its threshold is cleared", () => {
    const badges = computeProfileBadges({
      ...ZERO_STATE,
      lessons_completed: 1,
      exams_completed: 1,
      longest_streak_days: 3,
    });
    expect(badges.every((badge) => badge.earned)).toBe(true);
  });

  test("current_streak_days alone does not earn the streak badge once it has lapsed", () => {
    // A 3-day streak that later broke: current resets, but the achievement
    // of having once reached it must not un-earn itself.
    const badges = computeProfileBadges({
      ...ZERO_STATE,
      current_streak_days: 0,
      longest_streak_days: 3,
    });
    expect(badges.find((badge) => badge.id === "three-day-streak")?.earned).toBe(true);
  });
});
