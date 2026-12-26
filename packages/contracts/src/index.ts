import type { z } from "zod";

import type {
  accountSettingsSchema,
  activityEventSchema,
  notificationKindSchema,
  notificationSchema,
  annotationCreateRequestSchema,
  annotationUpdateRequestSchema,
  annotationResponseSchema,
  bookCreateRequestSchema,
  bookResponseSchema,
  challengeCreateRequestSchema,
  challengeResponseSchema,
  chapterCreateRequestSchema,
  chapterResponseSchema,
  clozeCardCreateRequestSchema,
  clozeCardResponseSchema,
  clozeDueCardResponseSchema,
  clozeRatingRequestSchema,
  clozeRatingSchema,
  clozeReviewStateResponseSchema,
  documentCreateRequestSchema,
  documentResponseSchema,
  documentSummaryResponseSchema,
  documentVersionResponseSchema,
  lessonSectionSchema,
  entitlementResponseSchema,
  activeLearningPlanSchema,
  planTodaySchema,
  extractedContentSchema,
  learningPlanCreateRequestSchema,
  learningPlanPreviewSchema,
  learningPlanRequestSchema,
  learningPlanResponseSchema,
  learningPlanSummarySchema,
  learningPlanUpdateRequestSchema,
  feedAuthorSchema,
  feedCategorySchema,
  feedImageUploadUrlRequestSchema,
  feedImageUploadUrlResponseSchema,
  feedPostCreateRequestSchema,
  feedPostResponseSchema,
  feedPostUpdateRequestSchema,
  flashcardCardSchema,
  flashcardCreateRequestSchema,
  flashcardImportItemSchema,
  flashcardImportRequestSchema,
  flashcardImportResultSchema,
  flashcardRatingRequestSchema,
  flashcardResponseSchema,
  flashcardReviewStateResponseSchema,
  flashcardScopeFilterSchema,
  flashcardScopeSchema,
  flashcardStatusSchema,
  flashcardSummaryResponseSchema,
  flashcardSuspensionRequestSchema,
  flashcardUpdateRequestSchema,
  questionImportErrorSchema,
  questionImportRequestSchema,
  questionImportResultSchema,
  lecturePdfResponseSchema,
  lessonPageInkResponseSchema,
  pageHighlightSchema,
  lessonPageInkUpdateRequestSchema,
  lessonTextInkSchema,
  explanationSchema,
  explanationCreateRequestSchema,
  explanationUpdateRequestSchema,
  explanationImageUploadRequestSchema,
  textStrokeSchema,
  pageWordsResponseSchema,
  meResponseSchema,
  notebookEntryCreateRequestSchema,
  notebookEntryResponseSchema,
  notebookEntryUpdateRequestSchema,
  profileStatsResponseSchema,
  publicProfileResponseSchema,
  profileUpdateRequestSchema,
  questionCreateRequestSchema,
  questionOptionSchema,
  questionResponseSchema,
  questionUpdateRequestSchema,
  recentLessonResponseSchema,
  replaceLectureTextRequestSchema,
  reviewRatingSchema,
  reviewSummaryBookSchema,
  reviewSummaryChapterSchema,
  reviewSummaryLessonSchema,
  reviewSummaryResponseSchema,
  strokePointSchema,
  strokeSchema,
  tagResponseSchema,
  uploadUrlRequestSchema,
  uploadUrlResponseSchema,
  upsertLecturePdfRequestSchema,
  userSummarySchema,
} from "@lp/validation";

export type AccountSettings = z.infer<typeof accountSettingsSchema>;
export type MeResponse = z.infer<typeof meResponseSchema>;
export type ProfileUpdateRequest = z.infer<typeof profileUpdateRequestSchema>;
export type ProfileStatsResponse = z.infer<typeof profileStatsResponseSchema>;
export type UserSummary = z.infer<typeof userSummarySchema>;
export type PublicProfile = z.infer<typeof publicProfileResponseSchema>;
export type ActivityEvent = z.infer<typeof activityEventSchema>;
export type NotificationKind = z.infer<typeof notificationKindSchema>;
export type AppNotification = z.infer<typeof notificationSchema>;
export type ChallengeCreateRequest = z.infer<typeof challengeCreateRequestSchema>;
export type Challenge = z.infer<typeof challengeResponseSchema>;
export type LearningPlanRequest = z.infer<typeof learningPlanRequestSchema>;
export type LearningPlanCreateRequest = z.infer<typeof learningPlanCreateRequestSchema>;
export type LearningPlanUpdateRequest = z.infer<typeof learningPlanUpdateRequestSchema>;
export type LearningPlanPreview = z.infer<typeof learningPlanPreviewSchema>;
export type LearningPlan = z.infer<typeof learningPlanResponseSchema>;
export type LearningPlanDay = LearningPlan["days"][number];
export type LearningPlanLesson = LearningPlanDay["lessons"][number];
export type PlanBookOrder = LearningPlan["book_order"];
export type LearningPlanSummary = z.infer<typeof learningPlanSummarySchema>;
export type ActiveLearningPlan = z.infer<typeof activeLearningPlanSchema>;
export type PlanToday = z.infer<typeof planTodaySchema>;
export type PlanTodayItem = PlanToday["items"][number];
export type PlanTodayKind = PlanTodayItem["kind"];
export type EntitlementResponse = z.infer<typeof entitlementResponseSchema>;
export type ExtractedContent = z.infer<typeof extractedContentSchema>;
export type DocumentVersionResponse = z.infer<typeof documentVersionResponseSchema>;
export type DocumentResponse = z.infer<typeof documentResponseSchema>;
export type LessonSection = z.infer<typeof lessonSectionSchema>;
export type DocumentSummaryResponse = z.infer<typeof documentSummaryResponseSchema>;
export type UploadUrlRequest = z.infer<typeof uploadUrlRequestSchema>;
export type UploadUrlResponse = z.infer<typeof uploadUrlResponseSchema>;
export type DocumentCreateRequest = z.infer<typeof documentCreateRequestSchema>;
export type LecturePdf = z.infer<typeof lecturePdfResponseSchema>;
export type ReplaceLectureTextRequest = z.infer<typeof replaceLectureTextRequestSchema>;
export type UpsertLecturePdfRequest = z.infer<typeof upsertLecturePdfRequestSchema>;
export type PageHighlight = z.infer<typeof pageHighlightSchema>;
export type LessonPageInk = z.infer<typeof lessonPageInkResponseSchema>;
export type LessonPageInkUpdateRequest = z.infer<typeof lessonPageInkUpdateRequestSchema>;
export type TextStroke = z.infer<typeof textStrokeSchema>;
export type LessonTextInk = z.infer<typeof lessonTextInkSchema>;
export type Explanation = z.infer<typeof explanationSchema>;
export type ExplanationCreateRequest = z.infer<typeof explanationCreateRequestSchema>;
export type ExplanationUpdateRequest = z.infer<typeof explanationUpdateRequestSchema>;
export type ExplanationImageUploadRequest = z.infer<typeof explanationImageUploadRequestSchema>;
export type PageWords = z.infer<typeof pageWordsResponseSchema>;
export type PageWord = PageWords["words"][number];
export type Annotation = z.infer<typeof annotationResponseSchema>;
export type AnnotationCreateRequest = z.infer<typeof annotationCreateRequestSchema>;
export type AnnotationUpdateRequest = z.infer<typeof annotationUpdateRequestSchema>;
export type Book = z.infer<typeof bookResponseSchema>;
export type BookCreateRequest = z.infer<typeof bookCreateRequestSchema>;
export type Chapter = z.infer<typeof chapterResponseSchema>;
export type ChapterCreateRequest = z.infer<typeof chapterCreateRequestSchema>;
export type RecentLesson = z.infer<typeof recentLessonResponseSchema>;
export type Flashcard = z.infer<typeof flashcardResponseSchema>;
export type FlashcardScope = z.infer<typeof flashcardScopeSchema>;
export type FlashcardStatus = z.infer<typeof flashcardStatusSchema>;
export type FlashcardScopeFilter = z.infer<typeof flashcardScopeFilterSchema>;
export type FlashcardCard = z.infer<typeof flashcardCardSchema>;
export type NextIntervals = FlashcardCard["next_intervals"];
export type FlashcardCreateRequest = z.infer<typeof flashcardCreateRequestSchema>;
export type FlashcardUpdateRequest = z.infer<typeof flashcardUpdateRequestSchema>;
export type FlashcardRatingRequest = z.infer<typeof flashcardRatingRequestSchema>;
export type FlashcardReviewState = z.infer<typeof flashcardReviewStateResponseSchema>;
export type FlashcardImportItem = z.infer<typeof flashcardImportItemSchema>;
export type FlashcardImportRequest = z.infer<typeof flashcardImportRequestSchema>;
export type FlashcardImportResult = z.infer<typeof flashcardImportResultSchema>;
export type FlashcardSummaryResponse = z.infer<typeof flashcardSummaryResponseSchema>;
export type FlashcardSuspensionRequest = z.infer<typeof flashcardSuspensionRequestSchema>;
/** The four SM-2 grades, shared by Review and Flashcards. */
export type ReviewRating = z.infer<typeof reviewRatingSchema>;
export type ClozeRating = z.infer<typeof clozeRatingSchema>;
export type ClozeCard = z.infer<typeof clozeCardResponseSchema>;
export type ClozeCardCreateRequest = z.infer<typeof clozeCardCreateRequestSchema>;
export type ClozeDueCard = z.infer<typeof clozeDueCardResponseSchema>;
export type ClozeRatingRequest = z.infer<typeof clozeRatingRequestSchema>;
export type ClozeReviewState = z.infer<typeof clozeReviewStateResponseSchema>;
export type ReviewSummaryLesson = z.infer<typeof reviewSummaryLessonSchema>;
export type ReviewSummaryChapter = z.infer<typeof reviewSummaryChapterSchema>;
export type ReviewSummaryBook = z.infer<typeof reviewSummaryBookSchema>;
export type ReviewSummaryResponse = z.infer<typeof reviewSummaryResponseSchema>;
export type Stroke = z.infer<typeof strokeSchema>;
export type StrokePoint = z.infer<typeof strokePointSchema>;
export type NotebookEntry = z.infer<typeof notebookEntryResponseSchema>;
export type NotebookEntryCreateRequest = z.infer<typeof notebookEntryCreateRequestSchema>;
export type NotebookEntryUpdateRequest = z.infer<typeof notebookEntryUpdateRequestSchema>;
export type QuestionOption = z.infer<typeof questionOptionSchema>;
export type Question = z.infer<typeof questionResponseSchema>;
export type QuestionCreateRequest = z.infer<typeof questionCreateRequestSchema>;
export type QuestionUpdateRequest = z.infer<typeof questionUpdateRequestSchema>;
export type Tag = z.infer<typeof tagResponseSchema>;
export type QuestionImportRequest = z.infer<typeof questionImportRequestSchema>;
export type QuestionImportResult = z.infer<typeof questionImportResultSchema>;
export type QuestionImportError = z.infer<typeof questionImportErrorSchema>;
export type FeedCategory = z.infer<typeof feedCategorySchema>;
export type FeedAuthor = z.infer<typeof feedAuthorSchema>;
export type FeedPost = z.infer<typeof feedPostResponseSchema>;
export type FeedPostCreateRequest = z.infer<typeof feedPostCreateRequestSchema>;
export type FeedPostUpdateRequest = z.infer<typeof feedPostUpdateRequestSchema>;
export type FeedImageUploadUrlRequest = z.infer<typeof feedImageUploadUrlRequestSchema>;
export type FeedImageUploadUrlResponse = z.infer<typeof feedImageUploadUrlResponseSchema>;
