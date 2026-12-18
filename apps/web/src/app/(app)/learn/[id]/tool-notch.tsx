"use client";

import type { ReactNode } from "react";

import { HIGHLIGHT_COLOR_NAMES, PEN_SIZES, PEN_SIZE_SCALE, pageColors, type PenSize } from "@lp/ui";

import {
  BulbIcon,
  ClozeIcon,
  EraserIcon,
  MarginsIcon,
  NoteIcon,
  PenIcon,
  UndoIcon,
} from "@/components/icons";
import { useToast } from "@/components/toast";
import { useI18n } from "@/lib/i18n";

import {
  toolAvailable,
  type LessonTool,
  type LessonViewMode,
  type SwatchIndex,
  type TextScale,
} from "./lesson-tools";

/**
 * The lesson's tools, in a notch glued to the left edge (design.md §5).
 * Slides right to sit beside the table of contents when that opens.
 *
 * Unavailable tools stay visible but dimmed, and say why when tapped --
 * `aria-disabled` rather than `disabled`, so the explanation is reachable.
 */
export function ToolNotch({
  tool,
  viewMode,
  onLessonTab,
  canUndo,
  tocOpen,
  onToggleToc,
  onSwatch,
  onPenSize,
  onEraserSize,
  onTool,
  onUndo,
  textScaleAvailable,
  textScale,
  onTextScale,
  isAdmin,
  margins,
  onMargins,
}: {
  tool: LessonTool;
  viewMode: LessonViewMode;
  onLessonTab: boolean;
  canUndo: boolean;
  tocOpen: boolean;
  onToggleToc: () => void;
  onSwatch: (color: SwatchIndex) => void;
  onPenSize: (size: PenSize) => void;
  onEraserSize: (size: PenSize) => void;
  onTool: (kind: "pen" | "eraser" | "note" | "cloze") => void;
  onUndo: () => void;
  /** Whether this tab renders prose the scale applies to (Lesson, Review). */
  textScaleAvailable: boolean;
  textScale: TextScale;
  onTextScale: () => void;
  /** Admins get one extra tool: marking which words Review hides. */
  isAdmin: boolean;
  /** PDF side margins to write notes in, and the toggle for them. */
  margins: boolean;
  onMargins: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();

  function guard(available: boolean, reason: string, action: () => void) {
    return () => {
      if (!onLessonTab) toast(t("lesson.tools.onlyInLesson"));
      else if (!available) toast(reason);
      else action();
    };
  }

  const penMode = tool?.kind === "pen";

  return (
    // The landmark lets screen-reader users jump straight to the tools.
    <aside aria-label={t("lesson.tools.toolbar")} data-no-swipe>
      <div
        role="toolbar"
        aria-label={t("lesson.tools.label")}
        aria-orientation="vertical"
        style={{ left: tocOpen ? 280 : 0 }}
        className="fixed top-1/2 z-[60] flex w-[42px] -translate-y-1/2 flex-col items-center gap-[3px] rounded-r-xl border border-l-0 border-border bg-background px-[5px] py-1.5 shadow-edge-left transition-[left] duration-[250ms] ease-in-out"
      >
        <ToolButton
          label={tocOpen ? t("lesson.tools.hideContents") : t("lesson.tools.showContents")}
          pressed={tocOpen}
          onClick={onToggleToc}
        >
          <span className="text-[22px] leading-none font-semibold">{tocOpen ? "‹" : "›"}</span>
        </ToolButton>

        {HIGHLIGHT_COLOR_NAMES.map((name, index) => {
          const swatch = index as SwatchIndex;
          const active =
            (tool?.kind === "highlight" || tool?.kind === "pen") && tool.color === swatch;
          return (
            <ToolButton
              key={name}
              label={t(penMode ? "lesson.tools.penColour" : "lesson.tools.highlight", {
                color: t(`colors.${name}`),
              })}
              title={t(penMode ? "lesson.tools.penColourTitle" : "lesson.tools.markerTitle", {
                color: t(`colors.${name}`),
                key: index + 1,
              })}
              pressed={active}
              dimmed={!onLessonTab}
              onClick={guard(true, "", () => onSwatch(swatch))}
            >
              <span
                className="block h-5 w-[13px] rounded-[4px]"
                style={{ background: pageColors.swatches[index] }}
              />
            </ToolButton>
          );
        })}

        <span aria-hidden="true" className="my-[3px] h-px w-[22px] bg-border" />

        <ToolButton
          label={t("lesson.tools.explain")}
          title={t("lesson.tools.explainTitle")}
          dimmed
          onClick={() => toast(t("lesson.tools.explainSoon"))}
        >
          <BulbIcon />
        </ToolButton>
        <ToolButton
          label={t("lesson.tools.note")}
          title={viewMode === "text" ? t("lesson.tools.noteTitle") : t("lesson.tools.noteTextOnly")}
          pressed={tool?.kind === "note"}
          dimmed={!onLessonTab || !toolAvailable("note", viewMode)}
          onClick={guard(toolAvailable("note", viewMode), t("lesson.tools.noteTextOnlyToast"), () =>
            onTool("note"),
          )}
        >
          <NoteIcon />
        </ToolButton>
        {isAdmin && (
          <ToolButton
            label={t("lesson.tools.reviewWords")}
            title={
              viewMode === "text"
                ? t("lesson.tools.reviewWordsTitle")
                : t("lesson.tools.reviewWordsTextOnly")
            }
            pressed={tool?.kind === "cloze"}
            dimmed={!onLessonTab || !toolAvailable("cloze", viewMode)}
            onClick={guard(
              toolAvailable("cloze", viewMode),
              t("lesson.tools.reviewWordsTextOnlyToast"),
              () => onTool("cloze"),
            )}
          >
            <ClozeIcon />
          </ToolButton>
        )}
        <ToolButton
          label={t("lesson.tools.pen")}
          title={viewMode === "pdf" ? t("lesson.tools.penTitle") : t("lesson.tools.penPdfOnly")}
          pressed={penMode}
          dimmed={!onLessonTab || !toolAvailable("pen", viewMode)}
          onClick={guard(toolAvailable("pen", viewMode), t("lesson.tools.penPdfOnlyToast"), () =>
            onTool("pen"),
          )}
        >
          <PenIcon />
        </ToolButton>
        {/* The nib sizes, only while the pen is in hand: a dot per size,
            drawn at that size, so the choice reads without a label. */}
        {penMode && (
          <div role="group" aria-label={t("notebook.penSizes")} className="flex flex-col gap-[3px]">
            {PEN_SIZES.map((size) => (
              <ToolButton
                key={size}
                label={t("notebook.penSize", { size: t(`penSizes.${size}`) })}
                pressed={tool.size === size}
                onClick={() => onPenSize(size)}
              >
                <span
                  className="block rounded-full bg-current"
                  style={{ width: 4 * PEN_SIZE_SCALE[size], height: 4 * PEN_SIZE_SCALE[size] }}
                />
              </ToolButton>
            ))}
          </div>
        )}
        <ToolButton
          label={t("lesson.tools.eraser")}
          title={t("lesson.tools.eraserTitle")}
          pressed={tool?.kind === "eraser"}
          dimmed={!onLessonTab}
          onClick={guard(true, "", () => onTool("eraser"))}
        >
          <EraserIcon />
        </ToolButton>
        {/* The eraser's sizes, on the pen's rule: only while it is in hand, a
            dot per size drawn at that size. */}
        {tool?.kind === "eraser" && (
          <div
            role="group"
            aria-label={t("notebook.eraserSizes")}
            className="flex flex-col gap-[3px]"
          >
            {PEN_SIZES.map((size) => (
              <ToolButton
                key={size}
                label={t("notebook.eraserSize", { size: t(`penSizes.${size}`) })}
                pressed={tool.size === size}
                onClick={() => onEraserSize(size)}
              >
                <span
                  className="block rounded-full bg-current"
                  style={{ width: 4 * PEN_SIZE_SCALE[size], height: 4 * PEN_SIZE_SCALE[size] }}
                />
              </ToolButton>
            ))}
          </div>
        )}
        <ToolButton
          label={t("lesson.tools.undo")}
          title={t("lesson.tools.undoTitle")}
          dimmed={!onLessonTab || !canUndo}
          onClick={guard(canUndo, t("lesson.nothingToUndo"), onUndo)}
        >
          <UndoIcon />
        </ToolButton>

        {/* View preferences rather than marking tools, so they sit below a
            separator of their own, and each is hidden where it would be
            inert rather than offered and dead.

            Text size: only the Lesson and Review tabs render prose that
            reads the scale. This used to claim it "works on every tab"; it
            never did -- nothing on Quizzes or Flashcards consumes
            textScale. design.md §6 scopes it to those two.

            Margins: there are no pages to put them beside in Text mode. */}
        {(textScaleAvailable || viewMode === "pdf") && (
          <span aria-hidden="true" className="my-[3px] h-px w-[22px] bg-border" />
        )}
        {textScaleAvailable && (
          <ToolButton
            label={t("lesson.tools.textSize")}
            title={t("lesson.tools.textSizeValue", { percent: textScale })}
            onClick={onTextScale}
          >
            <span className="text-[13px] leading-none font-extrabold">Aa</span>
          </ToolButton>
        )}
        {viewMode === "pdf" && (
          <ToolButton
            label={t("lesson.tools.margins")}
            title={t("lesson.tools.marginsTitle")}
            pressed={margins}
            dimmed={!onLessonTab}
            onClick={guard(true, "", onMargins)}
          >
            <MarginsIcon />
          </ToolButton>
        )}
      </div>
    </aside>
  );
}

function ToolButton({
  label,
  title,
  pressed,
  dimmed = false,
  onClick,
  children,
}: {
  label: string;
  title?: string;
  pressed?: boolean;
  dimmed?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      aria-disabled={dimmed || undefined}
      onClick={onClick}
      className="flex h-[31px] w-[31px] items-center justify-center rounded-sm border-[1.5px] border-transparent p-0 text-foreground transition-colors hover:bg-muted aria-disabled:opacity-30 aria-pressed:border-current aria-pressed:bg-muted"
    >
      {children}
    </button>
  );
}
