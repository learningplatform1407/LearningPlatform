import type {
  Annotation,
  AnnotationCreateRequest,
  AnnotationUpdateRequest,
  Book,
  BookCreateRequest,
  Chapter,
  ChapterCreateRequest,
  ClozeCard,
  ClozeCardCreateRequest,
  ClozeDueCard,
  ClozeRating,
  ClozeReviewState,
  DocumentCreateRequest,
  DocumentResponse,
  DocumentSummaryResponse,
  EntitlementResponse,
  FeedImageUploadUrlRequest,
  FeedImageUploadUrlResponse,
  FeedPost,
  FeedPostCreateRequest,
  FeedPostUpdateRequest,
  Flashcard,
  FlashcardCard,
  FlashcardCreateRequest,
  FlashcardImportRequest,
  FlashcardImportResult,
  FlashcardReviewState,
  FlashcardScopeFilter,
  FlashcardSummaryResponse,
  FlashcardUpdateRequest,
  QuestionImportRequest,
  QuestionImportResult,
  LessonPageInk,
  LessonPageInkUpdateRequest,
  LessonTextInk,
  Explanation,
  ExplanationCreateRequest,
  ExplanationImageUploadRequest,
  ExplanationUpdateRequest,
  PageWords,
  MeResponse,
  NotebookEntry,
  NotebookEntryCreateRequest,
  NotebookEntryUpdateRequest,
  ProfileStatsResponse,
  ProfileUpdateRequest,
  Question,
  QuestionCreateRequest,
  QuestionUpdateRequest,
  RecentLesson,
  ReplaceLectureTextRequest,
  ReviewRating,
  ReviewSummaryResponse,
  Tag,
  UploadUrlRequest,
  UploadUrlResponse,
  LecturePdf,
  UpsertLecturePdfRequest,
  ActivityEvent,
  AppNotification,
  Challenge,
  ChallengeCreateRequest,
  ActiveLearningPlan,
  PlanToday,
  LearningPlan,
  LearningPlanCreateRequest,
  LearningPlanPreview,
  LearningPlanRequest,
  LearningPlanSummary,
  LearningPlanUpdateRequest,
  PublicProfile,
  UserSummary,
} from "@lp/contracts";

// Minimal quiz-session types, defined inline here rather than threaded
// through @lp/contracts/@lp/validation (QUIZ-9) — this is deliberately the
// smallest slice needed for a manual test UI, not the full shared-schema
// pass. See docs/architecture/quizzes.md §7.2 for the wire contract.
export interface QuizQuestionOption {
  id: string;
  text: string;
}

export interface QuizSessionQuestion {
  position: number;
  prompt: string;
  kind: "single" | "multi";
  scoring_scheme: string;
  points_possible: number;
  options: QuizQuestionOption[];
  selected_option_ids: string[] | null;
  answered_at: string | null;
  points_awarded: number | null;
  outcome: "correct" | "partial" | "incorrect" | null;
}

export interface QuizSession {
  id: string;
  status: "active" | "paused" | "completed" | "expired" | "cancelled";
  reveal_mode: "immediate" | "on_finish";
  question_count: number;
  duration_seconds: number | null;
  remaining_seconds: number | null;
  server_time: string;
  points_awarded: number | null;
  points_possible: number | null;
  finished_at: string | null;
  questions: QuizSessionQuestion[];
}

/**
 * Topic axis (chapters/lessons) ORs together and expands to
 * lessons server-side; the tag axis ANDs. Omitting every topic field means
 * "no topic filter" — which is *not* the same as selecting every node, since
 * only the former also includes questions attached to no lesson.
 */
export interface TopicFilter {
  chapterIds?: string[];
  documentIds?: string[];
  tagIds?: string[];
}

export interface QuizSessionCreateRequest {
  chapter_ids?: string[];
  document_ids?: string[];
  tag_ids?: string[];
  question_count: number;
  duration_seconds?: number | null;
  reveal_mode: "immediate" | "on_finish";
  /** "repeat": only the questions to repeat (missed, not since right twice
   * in a row), the longest-ago answered first. */
  focus?: "all" | "repeat";
  /** What started it: the plan's "Today" list ticks its quizzes off by it. */
  source?: "plan_today" | null;
}

/** A graded question with its answer key revealed — no session position. */
export interface QuestionReveal {
  prompt: string;
  kind: "single" | "multi";
  points_awarded: number;
  points_possible: number;
  outcome: "correct" | "partial" | "incorrect";
  explanation: string | null;
  /** Lesson sentences behind the options, for "See in lesson". Present
   * once the question has been answered; absent from an older API. */
  source_quotes?: string[];
  /** The lesson section those quotes sit in, when they were found. */
  section_id?: string | null;
  options: QuizOptionResult[];
}

export interface BankTreeLesson {
  id: string;
  title: string;
  question_count: number;
  answered_count: number;
  // Outcome breakdown and points over the *answered* subset only. Rates
  // (success/failure/average score) are derived from these raw counts via
  // computeBankStatsRates below, rather than sent pre-divided.
  correct_count: number;
  partial_count: number;
  incorrect_count: number;
  points_awarded: number;
  points_possible: number;
  // Lesson-completion rollup (Library's progress bars). Same shape at every
  // level of the tree — a lesson is a one-lesson subtree of itself — so
  // these are each 0 or 1 here, and the sum of children at every container
  // level above. `eligible` excludes lessons with zero published questions;
  // `completed` is success_rate >= the server's threshold.
  eligible_lesson_count: number;
  completed_lesson_count: number;
}

export interface BankTreeChapter extends BankTreeLesson {
  lessons: BankTreeLesson[];
}

export interface BankTreeBook extends BankTreeLesson {
  chapters: BankTreeChapter[];
}

export interface BankTree {
  books: BankTreeBook[];
  uncategorized_lessons: BankTreeLesson[];
  unassigned_question_count: number;
  unassigned_answered_count: number;
  unassigned_correct_count: number;
  unassigned_partial_count: number;
  unassigned_incorrect_count: number;
  unassigned_points_awarded: number;
  unassigned_points_possible: number;
}

/** The raw tally any bank node (lesson, chapter, book, or the
 * unassigned bucket) carries, shared so web and mobile derive the same
 * rates from the same numbers instead of each re-deriving them. */
export interface BankStatsCounts {
  question_count: number;
  answered_count: number;
  correct_count: number;
  partial_count: number;
  incorrect_count: number;
  points_awarded: number;
  points_possible: number;
}

export interface BankStatsRates {
  pending_count: number;
  /** correct_count / answered_count — null when nothing's been answered yet,
   * distinct from a real 0% (answered everything and got it all wrong). */
  success_rate: number | null;
  /** incorrect_count / answered_count. Partial attempts count toward
   * neither rate — they're their own outcome, not halfway between the two. */
  failure_rate: number | null;
  /** points_awarded / points_possible over the answered subset. */
  average_score: number | null;
}

export function computeBankStatsRates(counts: BankStatsCounts): BankStatsRates {
  return {
    pending_count: counts.question_count - counts.answered_count,
    success_rate: counts.answered_count > 0 ? counts.correct_count / counts.answered_count : null,
    failure_rate: counts.answered_count > 0 ? counts.incorrect_count / counts.answered_count : null,
    average_score:
      counts.points_possible > 0 ? counts.points_awarded / counts.points_possible : null,
  };
}

/** Folds several nodes' counts into one, e.g. to get an "overall" figure
 * across every book, the uncategorized bucket, and the unassigned bucket. */
export function sumBankStatsCounts(nodes: BankStatsCounts[]): BankStatsCounts {
  return nodes.reduce<BankStatsCounts>(
    (total, node) => ({
      question_count: total.question_count + node.question_count,
      answered_count: total.answered_count + node.answered_count,
      correct_count: total.correct_count + node.correct_count,
      partial_count: total.partial_count + node.partial_count,
      incorrect_count: total.incorrect_count + node.incorrect_count,
      points_awarded: total.points_awarded + node.points_awarded,
      points_possible: total.points_possible + node.points_possible,
    }),
    {
      question_count: 0,
      answered_count: 0,
      correct_count: 0,
      partial_count: 0,
      incorrect_count: 0,
      points_awarded: 0,
      points_possible: 0,
    },
  );
}

/** The lesson-completion counts any bank node (lesson, chapter, book)
 * carries — a lesson is 0/1 of itself, a container the sum of its
 * descendants. Shared so Library's progress bars and any future caller
 * derive the same percentage from the same numbers. */
export interface LessonCompletionCounts {
  eligible_lesson_count: number;
  completed_lesson_count: number;
}

/** completed / eligible as a 0–100 percentage, or null when nothing in this
 * subtree is eligible — same null-for-empty contract as
 * computeBankStatsRates, so every caller renders "nothing to show" the
 * same way instead of a divide-by-zero or a misleading 0%. */
export function computeLessonCompletionPercent(counts: LessonCompletionCounts): number | null {
  if (counts.eligible_lesson_count === 0) return null;
  return (counts.completed_lesson_count / counts.eligible_lesson_count) * 100;
}

export interface ProfileBadge {
  id: string;
  emoji: string;
  label: string;
  description: string;
  earned: boolean;
}

/** Placeholder achievement badges for the profile page, derived entirely
 * from already-fetched stats — there is no badges table or endpoint yet.
 * Shared so web and mobile render the same set from the same numbers.
 * Streak uses `longest_streak_days`, not `current_streak_days`, so an
 * earned badge never un-earns itself after a later gap. */
export function computeProfileBadges(stats: ProfileStatsResponse): ProfileBadge[] {
  return [
    {
      id: "joined",
      emoji: "🎉",
      label: "Welcome aboard",
      description: "Joined the platform",
      earned: true,
    },
    {
      id: "first-lesson",
      emoji: "📘",
      label: "First lesson",
      description: "Complete your first lesson",
      earned: stats.lessons_completed >= 1,
    },
    {
      id: "first-exam",
      emoji: "🏆",
      label: "First exam",
      description: "Complete your first exam",
      earned: stats.exams_completed >= 1,
    },
    {
      id: "three-day-streak",
      emoji: "🔥",
      label: "On a roll",
      description: "Reach a 3-day streak",
      earned: stats.longest_streak_days >= 3,
    },
  ];
}

export interface QuizAnswerSaved {
  saved: true;
}

export interface QuizOptionResult {
  id: string;
  text: string;
  in_key: boolean;
  selected: boolean;
  classified_correctly: boolean;
  rationale: string | null;
}

export interface QuizQuestionResult {
  position: number;
  prompt: string;
  kind: "single" | "multi";
  points_awarded: number;
  points_possible: number;
  outcome: "correct" | "partial" | "incorrect";
  explanation: string | null;
  /** Lesson sentences behind the options, for "See in lesson". Present
   * once the question has been answered; absent from an older API. */
  source_quotes?: string[];
  /** The lesson section those quotes sit in, when they were found. */
  section_id?: string | null;
  options: QuizOptionResult[];
}

export interface QuizSessionResults {
  id: string;
  status: "completed" | "expired" | "cancelled";
  reveal_mode: "immediate" | "on_finish";
  points_awarded: number | null;
  points_possible: number | null;
  finished_at: string | null;
  questions: QuizQuestionResult[];
}

export interface QuizSessionHistoryItem {
  id: string;
  status: "active" | "paused" | "completed" | "expired" | "cancelled";
  reveal_mode: "immediate" | "on_finish";
  question_count: number;
  points_awarded: number | null;
  points_possible: number | null;
  finished_at: string | null;
  created_at: string;
}

export interface QuizAvailableCount {
  available: number;
}

export interface QuestionBankTag {
  id: string;
  slug: string;
  label: string;
}

/** The caller's own standing on one question — latest attempt only. */
export interface QuestionProgress {
  outcome: "correct" | "partial" | "incorrect";
  points_awarded: number;
  points_possible: number;
  attempt_count: number;
  last_answered_at: string;
}

// Daily-question types, inline here for the same reason the quiz-session ones
// above are (QUIZ-9): the question shapes they compose are not in
// @lp/contracts/@lp/validation either, so threading these through zod would
// mean writing a second definition of the question-bank item — duplicating
// the one shape whose single definition is, per QuestionBankItem below, the
// entire safety story. The shared-schema pass is its own piece of work.

/** The day's question as someone who has not answered it may see it: no
 * answer key, no rationales, no explanation. */
export interface DailyQuestionPrompt {
  id: string;
  prompt: string;
  kind: "single" | "multi";
  difficulty: "easy" | "medium" | "hard";
  points_possible: number;
  options: QuizQuestionOption[];
}

/** How the people you follow did on today's question: correct or not, never
 * what they picked. Served only once you've answered (403 `answer_first`). */
export interface DailyFollowing {
  answered_count: number;
  correct_count: number;
  answers: {
    user: { id: string; display_name: string | null; avatar_url: string | null };
    outcome: string;
  }[];
}

export interface DailyQuestion {
  for_date: string;
  /** The institution's today. Never compute this from the device clock — a
   * phone in another timezone, or simply set wrong, would disagree about
   * which question is current. Same rule as QuizSession.server_time. */
  server_today: string;
  answerable: boolean;
  /** `null` only when the bank holds no published question at all. */
  question: DailyQuestionPrompt | null;
  /** Non-null **iff** this caller answered that day, and the only field that
   * ever carries the answer key. */
  attempt: QuestionReveal | null;
}

export interface DailyQuestionDay {
  for_date: string;
  answered: boolean;
  outcome: "correct" | "partial" | "incorrect" | null;
}

export interface DailyQuestionCalendar {
  server_today: string;
  days: DailyQuestionDay[];
}

export interface DailyQuestionAdminDay {
  for_date: string;
  question: DailyQuestionPrompt | null;
  overridden: boolean;
  answer_count: number;
  can_change: boolean;
}

export interface DailyQuestionAdmin {
  server_today: string;
  /** How many days past `server_today` these rows cover. Build the schedule's
   * window from this rather than from a constant of your own, or the two
   * disagree and days get silently hidden, or drawn but never returned. */
  horizon_days: number;
  days: DailyQuestionAdminDay[];
}

/** Student-facing view of a bank question: no answer key, by design. */
export interface QuestionBankItem {
  id: string;
  prompt: string;
  kind: "single" | "multi";
  difficulty: "easy" | "medium" | "hard";
  points_possible: number;
  document_id: string | null;
  options: QuizQuestionOption[];
  tags: QuestionBankTag[];
  /** `null` when never attempted — distinct from attempted and scoring zero. */
  progress: QuestionProgress | null;
  /** The caller's own heart on it; absent from an older API. */
  is_favourite?: boolean;
}

export interface ApiClientConfig {
  baseUrl: string;
  getAccessToken: () => Promise<string | null>;
}

/**
 * The widths, in pixels, a page image may be requested at -- the API's own
 * ladder (services/api/app/ink/service.py::PAGE_IMAGE_WIDTHS), which refuses
 * anything off it. A client asks for the smallest step that covers the
 * device pixels it is about to fill; the steps are close together because
 * overshooting costs the client a bigger decoded bitmap for every page it
 * has mounted, not just a few more bytes.
 */
export const PAGE_IMAGE_WIDTHS = [640, 960, 1280, 1600, 1920] as const;

export type PageImageWidth = (typeof PAGE_IMAGE_WIDTHS)[number];

export class ApiClientError extends Error {
  status: number;
  body: unknown;

  constructor(status: number, body: unknown) {
    super(`API request failed with status ${status}`);
    this.name = "ApiClientError";
    this.status = status;
    this.body = body;
  }
}

/** Repeated query params, the shape FastAPI expects for list[UUID]. */
function topicParams(filter?: TopicFilter): URLSearchParams {
  const query = new URLSearchParams();
  for (const id of filter?.chapterIds ?? []) query.append("chapter_ids", id);
  for (const id of filter?.documentIds ?? []) query.append("document_ids", id);
  for (const id of filter?.tagIds ?? []) query.append("tag_ids", id);
  return query;
}

export function createApiClient(config: ApiClientConfig) {
  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const token = await config.getAccessToken();
    const response = await fetch(`${config.baseUrl}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init?.headers,
      },
    });

    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new ApiClientError(response.status, body);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    return (await response.json()) as T;
  }

  return {
    getMe: () => request<MeResponse>("/v1/me"),
    updateMe: (data: ProfileUpdateRequest) =>
      request<MeResponse>("/v1/me", { method: "PATCH", body: JSON.stringify(data) }),
    deleteMe: () => request<void>("/v1/me", { method: "DELETE" }),
    getMyEntitlements: () => request<EntitlementResponse[]>("/v1/me/entitlements"),
    /** Every lesson, or one chapter's ("none": the uncategorized ones). */
    listDocuments: (chapterId?: string) =>
      request<DocumentSummaryResponse[]>(
        chapterId ? `/v1/documents?chapter_id=${encodeURIComponent(chapterId)}` : "/v1/documents",
      ),
    getDocument: (id: string) => request<DocumentResponse>(`/v1/documents/${id}`),
    requestDocumentUploadUrl: (data: UploadUrlRequest) =>
      request<UploadUrlResponse>("/v1/documents/upload-url", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    createDocument: (data: DocumentCreateRequest) =>
      request<DocumentResponse>("/v1/documents", { method: "POST", body: JSON.stringify(data) }),
    replaceLectureText: (documentId: string, data: ReplaceLectureTextRequest) =>
      request<DocumentResponse>(`/v1/documents/${documentId}/replace`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    upsertLecturePdf: (documentId: string, data: UpsertLecturePdfRequest) =>
      request<LecturePdf>(`/v1/documents/${documentId}/pdf`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    getPageWords: (documentId: string, pageNumber: number) =>
      request<PageWords>(`/v1/documents/${documentId}/pages/${pageNumber}/words`),
    /**
     * Where one page of a lecture PDF is rendered as an image, at one of
     * PAGE_IMAGE_WIDTHS.
     *
     * An address rather than a request, because an image view does the
     * fetching: it caches what it loads by URL, which is the whole reason
     * the width is a step off a ladder rather than the reader's exact zoom.
     * The token to ask with comes from `authHeaders`.
     */
    pageImageUrl: (documentId: string, pageNumber: number, width: PageImageWidth) =>
      `${config.baseUrl}/v1/documents/${documentId}/pages/${pageNumber}/image?width=${width}`,
    /** The headers an image view needs to fetch a `pageImageUrl`. */
    authHeaders: async (): Promise<Record<string, string>> => {
      const token = await config.getAccessToken();
      return token ? { Authorization: `Bearer ${token}` } : {};
    },
    getPageInk: (documentId: string, pageNumber: number) =>
      request<LessonPageInk>(`/v1/documents/${documentId}/pages/${pageNumber}/ink`),
    updatePageInk: (documentId: string, pageNumber: number, data: LessonPageInkUpdateRequest) =>
      request<LessonPageInk>(`/v1/documents/${documentId}/pages/${pageNumber}/ink`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    getTextInk: (documentId: string) =>
      request<LessonTextInk>(`/v1/documents/${documentId}/text-ink`),
    updateTextInk: (documentId: string, data: LessonTextInk) =>
      request<LessonTextInk>(`/v1/documents/${documentId}/text-ink`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    listExplanations: (documentId: string) =>
      request<Explanation[]>(`/v1/documents/${documentId}/explanations`),
    createExplanation: (documentId: string, data: ExplanationCreateRequest) =>
      request<Explanation>(`/v1/documents/${documentId}/explanations`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    updateExplanation: (
      documentId: string,
      explanationId: string,
      data: ExplanationUpdateRequest,
    ) =>
      request<Explanation>(`/v1/documents/${documentId}/explanations/${explanationId}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    deleteExplanation: (documentId: string, explanationId: string) =>
      request<void>(`/v1/documents/${documentId}/explanations/${explanationId}`, {
        method: "DELETE",
      }),
    requestExplanationImageUploadUrl: (documentId: string, data: ExplanationImageUploadRequest) =>
      request<UploadUrlResponse>(`/v1/documents/${documentId}/explanations/image-upload-url`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    listAnnotations: (documentId: string) =>
      request<Annotation[]>(`/v1/documents/${documentId}/annotations`),
    createAnnotation: (documentId: string, data: AnnotationCreateRequest) =>
      request<Annotation>(`/v1/documents/${documentId}/annotations`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    updateAnnotation: (documentId: string, annotationId: string, data: AnnotationUpdateRequest) =>
      request<Annotation>(`/v1/documents/${documentId}/annotations/${annotationId}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    deleteAnnotation: (documentId: string, annotationId: string) =>
      request<void>(`/v1/documents/${documentId}/annotations/${annotationId}`, {
        method: "DELETE",
      }),
    listBooks: () => request<Book[]>("/v1/books"),
    createBook: (data: BookCreateRequest) =>
      request<Book>("/v1/books", { method: "POST", body: JSON.stringify(data) }),
    listChapters: (bookId: string) => request<Chapter[]>(`/v1/books/${bookId}/chapters`),
    createChapter: (bookId: string, data: ChapterCreateRequest) =>
      request<Chapter>(`/v1/books/${bookId}/chapters`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    listRecentLessons: (limit?: number) =>
      request<RecentLesson[]>(`/v1/me/recent-lessons${limit ? `?limit=${limit}` : ""}`),
    getReviewSummary: () => request<ReviewSummaryResponse>("/v1/me/review-summary"),
    getMyStats: () => request<ProfileStatsResponse>("/v1/me/stats"),
    searchUsers: (query: string) =>
      request<UserSummary[]>(`/v1/users/search?q=${encodeURIComponent(query)}`),
    getUserProfile: (userId: string) => request<PublicProfile>(`/v1/users/${userId}`),
    followUser: (userId: string) => request<void>(`/v1/users/${userId}/follow`, { method: "POST" }),
    unfollowUser: (userId: string) =>
      request<void>(`/v1/users/${userId}/follow`, { method: "DELETE" }),
    removeFollower: (userId: string) =>
      request<void>(`/v1/me/followers/${userId}`, { method: "DELETE" }),
    listFollowing: () => request<UserSummary[]>("/v1/me/following"),
    listFollowers: () => request<UserSummary[]>("/v1/me/followers"),
    /** The people you follow, newest first. Page back with the last event's `created_at`. */
    listFollowingActivity: (page: { before?: string; limit?: number } = {}) => {
      const query = new URLSearchParams();
      if (page.before) query.set("before", page.before);
      if (page.limit) query.set("limit", String(page.limit));
      const suffix = query.size ? `?${query}` : "";
      return request<ActivityEvent[]>(`/v1/me/activity${suffix}`);
    },
    listNotifications: () => request<AppNotification[]>("/v1/me/notifications"),
    dismissNotification: (id: string) =>
      request<void>(`/v1/me/notifications/${id}/dismiss`, { method: "POST" }),
    dismissAllNotifications: () =>
      request<void>("/v1/me/notifications/dismiss-all", { method: "POST" }),
    createChallenge: (data: ChallengeCreateRequest) =>
      request<Challenge>("/v1/challenges", { method: "POST", body: JSON.stringify(data) }),
    listChallenges: () => request<Challenge[]>("/v1/me/challenges"),
    getChallenge: (id: string) => request<Challenge>(`/v1/challenges/${id}`),
    /** Starts your attempt: the challenger's questions, order and timer. */
    acceptChallenge: (id: string) =>
      request<QuizSession>(`/v1/challenges/${id}/accept`, { method: "POST" }),
    declineChallenge: (id: string) =>
      request<Challenge>(`/v1/challenges/${id}/decline`, { method: "POST" }),
    listUserActivity: (userId: string) => request<ActivityEvent[]>(`/v1/users/${userId}/activity`),
    /** The schedule these choices would make, without saving it. */
    previewLearningPlan: (data: LearningPlanRequest) =>
      request<LearningPlanPreview>("/v1/learning-plans/preview", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    /** 409 `active_plan_exists` unless `replace` is set. */
    createLearningPlan: (data: LearningPlanCreateRequest) =>
      request<LearningPlan>("/v1/learning-plans", { method: "POST", body: JSON.stringify(data) }),
    /** The institution's today, and the active plan or null, caught up with
     * the calendar first. */
    getActiveLearningPlan: () => request<ActiveLearningPlan>("/v1/learning-plans/active"),
    getPlanToday: () => request<PlanToday>("/v1/learning-plans/active/today"),
    listLearningPlans: () => request<LearningPlanSummary[]>("/v1/learning-plans"),
    updateLearningPlan: (id: string, data: LearningPlanUpdateRequest) =>
      request<LearningPlan>(`/v1/learning-plans/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    abandonLearningPlan: (id: string) =>
      request<LearningPlanSummary>(`/v1/learning-plans/${id}/abandon`, { method: "POST" }),
    setPlanLessonDone: (planId: string, documentId: string, done: boolean) =>
      request<LearningPlan>(`/v1/learning-plans/${planId}/lessons/${documentId}/done`, {
        method: done ? "PUT" : "DELETE",
      }),
    /** Newest first. `limit`/`offset` exist so paging is additive later; the
     * UI fetches one page today, which is why it has no offset skew to
     * handle. See docs/architecture/feed.md. */
    listFeed: (params?: { limit?: number; offset?: number }) => {
      const query = new URLSearchParams();
      if (params?.limit !== undefined) query.set("limit", String(params.limit));
      if (params?.offset !== undefined) query.set("offset", String(params.offset));
      const qs = query.toString();
      return request<FeedPost[]>(`/v1/feed${qs ? `?${qs}` : ""}`);
    },
    createFeedPost: (data: FeedPostCreateRequest) =>
      request<FeedPost>("/v1/feed", { method: "POST", body: JSON.stringify(data) }),
    updateFeedPost: (postId: string, data: FeedPostUpdateRequest) =>
      request<FeedPost>(`/v1/feed/${postId}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    deleteFeedPost: (postId: string) => request<void>(`/v1/feed/${postId}`, { method: "DELETE" }),
    /** Step one of three: mint a key and a signed upload token, then
     * `uploadToSignedUrl` into `feed-images`, then create the post with the
     * returned `storage_path`. The bucket has no client write policy, so this
     * admin-gated call is the only way in. */
    requestFeedImageUploadUrl: (data: FeedImageUploadUrlRequest) =>
      request<FeedImageUploadUrlResponse>("/v1/feed/image-upload-url", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    listQuestions: (params?: {
      status?: string;
      tagId?: string;
      documentId?: string;
      limit?: number;
      offset?: number;
    }) => {
      const query = new URLSearchParams();
      if (params?.status) query.set("status", params.status);
      if (params?.tagId) query.set("tag_id", params.tagId);
      if (params?.documentId) query.set("document_id", params.documentId);
      if (params?.limit !== undefined) query.set("limit", String(params.limit));
      if (params?.offset !== undefined) query.set("offset", String(params.offset));
      const qs = query.toString();
      return request<Question[]>(`/v1/questions${qs ? `?${qs}` : ""}`);
    },
    createQuestion: (data: QuestionCreateRequest) =>
      request<Question>("/v1/questions", { method: "POST", body: JSON.stringify(data) }),
    getQuestion: (id: string) => request<Question>(`/v1/questions/${id}`),
    updateQuestion: (id: string, data: QuestionUpdateRequest) =>
      request<Question>(`/v1/questions/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    archiveQuestion: (id: string) => request<Question>(`/v1/questions/${id}`, { method: "DELETE" }),
    importQuestions: (data: QuestionImportRequest, dryRun = false) =>
      request<QuestionImportResult>(`/v1/questions/import${dryRun ? "?dry_run=true" : ""}`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    listTags: () => request<Tag[]>("/v1/tags"),
    listQuestionBank: (
      params?: TopicFilter & {
        unassigned?: boolean;
        /** Only the caller's favourites. */
        favourites?: boolean;
        limit?: number;
        offset?: number;
      },
    ) => {
      const query = topicParams(params);
      if (params?.unassigned) query.set("unassigned", "true");
      if (params?.favourites) query.set("favourites", "true");
      if (params?.limit !== undefined) query.set("limit", String(params.limit));
      if (params?.offset !== undefined) query.set("offset", String(params.offset));
      const qs = query.toString();
      return request<QuestionBankItem[]>(`/v1/question-bank${qs ? `?${qs}` : ""}`);
    },
    getQuestionBankTree: () => request<BankTree>("/v1/question-bank/tree"),
    answerBankQuestion: (questionId: string, selectedOptionIds: string[]) =>
      request<QuestionReveal>(`/v1/question-bank/${questionId}/answers`, {
        method: "POST",
        body: JSON.stringify({ selected_option_ids: selectedOptionIds }),
      }),
    /** Hearts a question; idempotent. */
    favouriteQuestion: (questionId: string) =>
      request<void>(`/v1/question-bank/${questionId}/favourite`, { method: "PUT" }),
    /** Removes the heart; idempotent. */
    unfavouriteQuestion: (questionId: string) =>
      request<void>(`/v1/question-bank/${questionId}/favourite`, { method: "DELETE" }),
    /** Today's question, drawn server-side on first read of the day. */
    getDailyQuestion: () => request<DailyQuestion>("/v1/daily-question"),
    getDailyFollowing: () => request<DailyFollowing>("/v1/daily-question/following"),
    getDailyQuestionCalendar: (params: { start: string; end: string }) => {
      const query = new URLSearchParams({ start: params.start, end: params.end });
      return request<DailyQuestionCalendar>(`/v1/daily-question/calendar?${query}`);
    },
    getDailyQuestionForDate: (forDate: string) =>
      request<DailyQuestion>(`/v1/daily-question/${forDate}`),
    /** No date: the day being answered is always the server's today, and
     * `questionId` is the concurrency token. A stale one means the day rolled
     * over mid-answer and comes back as a 409 to refetch on, rather than
     * being recorded against the wrong question. */
    answerDailyQuestion: (questionId: string, selectedOptionIds: string[]) =>
      request<DailyQuestion>("/v1/daily-question/answer", {
        method: "POST",
        body: JSON.stringify({
          question_id: questionId,
          selected_option_ids: selectedOptionIds,
        }),
      }),
    getDailyQuestionAdmin: () => request<DailyQuestionAdmin>("/v1/admin/daily-question"),
    /** `questionId: null` redraws at random, excluding the current pick. */
    setDailyQuestion: (forDate: string, questionId: string | null) =>
      request<DailyQuestionAdminDay>(`/v1/admin/daily-question/${forDate}`, {
        method: "PUT",
        body: JSON.stringify({ question_id: questionId }),
      }),
    getCurrentQuizSession: () => request<QuizSession | null>("/v1/quiz-sessions/current"),
    listQuizSessionHistory: () => request<QuizSessionHistoryItem[]>("/v1/quiz-sessions"),
    getQuizAvailableCount: (params?: TopicFilter) => {
      const qs = topicParams(params).toString();
      return request<QuizAvailableCount>(`/v1/quiz-sessions/available-count${qs ? `?${qs}` : ""}`);
    },
    startQuizSession: (data: QuizSessionCreateRequest) =>
      request<QuizSession>("/v1/quiz-sessions", { method: "POST", body: JSON.stringify(data) }),
    getQuizSession: (id: string) => request<QuizSession>(`/v1/quiz-sessions/${id}`),
    answerQuizQuestion: (id: string, position: number, selectedOptionIds: string[]) =>
      request<QuizAnswerSaved | QuizQuestionResult>(`/v1/quiz-sessions/${id}/answers/${position}`, {
        method: "PUT",
        body: JSON.stringify({ selected_option_ids: selectedOptionIds }),
      }),
    pauseQuizSession: (id: string) =>
      request<QuizSession>(`/v1/quiz-sessions/${id}/pause`, { method: "POST" }),
    resumeQuizSession: (id: string) =>
      request<QuizSession>(`/v1/quiz-sessions/${id}/resume`, { method: "POST" }),
    cancelQuizSession: (id: string) =>
      request<QuizSession>(`/v1/quiz-sessions/${id}/cancel`, { method: "POST" }),
    submitQuizSession: (id: string) =>
      request<QuizSession>(`/v1/quiz-sessions/${id}/submit`, { method: "POST" }),
    getQuizResults: (id: string) => request<QuizSessionResults>(`/v1/quiz-sessions/${id}/results`),
    listFlashcards: (documentId: string, scope?: FlashcardScopeFilter) =>
      request<Flashcard[]>(
        `/v1/documents/${documentId}/flashcards${scope ? `?scope=${scope}` : ""}`,
      ),
    listDueFlashcards: (
      documentId: string,
      params?: { scope?: FlashcardScopeFilter; limit?: number },
    ) => {
      const query = new URLSearchParams();
      if (params?.scope) query.set("scope", params.scope);
      if (params?.limit !== undefined) query.set("limit", String(params.limit));
      const suffix = query.toString() ? `?${query}` : "";
      return request<FlashcardCard[]>(`/v1/documents/${documentId}/flashcards/due${suffix}`);
    },
    createFlashcard: (documentId: string, data: FlashcardCreateRequest) =>
      request<Flashcard>(`/v1/documents/${documentId}/flashcards`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    updateFlashcard: (flashcardId: string, data: FlashcardUpdateRequest) =>
      request<Flashcard>(`/v1/flashcards/${flashcardId}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    deleteFlashcard: (flashcardId: string) =>
      request<void>(`/v1/flashcards/${flashcardId}`, { method: "DELETE" }),
    submitFlashcardReview: (flashcardId: string, rating: ReviewRating) =>
      request<FlashcardReviewState>(`/v1/flashcards/${flashcardId}/review`, {
        method: "POST",
        body: JSON.stringify({ rating }),
      }),
    /** Takes a card out of the caller's rotation, or puts it back. PUT with a
     * field rather than a toggle, so retrying is harmless. */
    setFlashcardSuspension: (flashcardId: string, suspended: boolean) =>
      request<FlashcardReviewState>(`/v1/flashcards/${flashcardId}/suspension`, {
        method: "PUT",
        body: JSON.stringify({ suspended }),
      }),
    getFlashcardSummary: () => request<FlashcardSummaryResponse>("/v1/me/flashcard-summary"),
    importFlashcards: (data: FlashcardImportRequest, dryRun: boolean) =>
      request<FlashcardImportResult>(`/v1/flashcards/import?dry_run=${dryRun}`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    listClozeCards: (documentId: string) =>
      request<ClozeCard[]>(`/v1/documents/${documentId}/cloze-cards`),
    /** Admin only: marks a passage of one paragraph as a review word. The
     * answer is sliced from the lesson server-side, so only the offsets
     * travel -- see docs/architecture/review-words.md. */
    markClozeCard: (documentId: string, data: ClozeCardCreateRequest) =>
      request<ClozeCard>(`/v1/documents/${documentId}/cloze-cards`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    /** Admin only: unmarks a review word, and with it every learner's
     * progress against that word. */
    unmarkClozeCard: (documentId: string, clozeCardId: string) =>
      request<void>(`/v1/documents/${documentId}/cloze-cards/${clozeCardId}`, {
        method: "DELETE",
      }),
    listDueClozeCards: (documentId: string) =>
      request<ClozeDueCard[]>(`/v1/documents/${documentId}/cloze-cards/due`),
    submitClozeReview: (documentId: string, clozeCardId: string, rating: ClozeRating) =>
      request<ClozeReviewState>(`/v1/documents/${documentId}/cloze-cards/${clozeCardId}/review`, {
        method: "POST",
        body: JSON.stringify({ rating }),
      }),
    listNotebookEntries: () => request<NotebookEntry[]>("/v1/notebook-entries"),
    createNotebookEntry: (data: NotebookEntryCreateRequest) =>
      request<NotebookEntry>("/v1/notebook-entries", {
        method: "POST",
        body: JSON.stringify(data),
      }),
    updateNotebookEntry: (id: string, data: NotebookEntryUpdateRequest) =>
      request<NotebookEntry>(`/v1/notebook-entries/${id}`, {
        method: "PUT",
        body: JSON.stringify(data),
      }),
    deleteNotebookEntry: (id: string) =>
      request<void>(`/v1/notebook-entries/${id}`, { method: "DELETE" }),
  };
}
