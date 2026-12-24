"use client";

import { useRef, useState, type ChangeEvent } from "react";

import type { Explanation } from "@lp/contracts";
import { parseExplanation, withImage, type ExplanationRun } from "@lp/ui";

import { useI18n } from "@/lib/i18n";

import { ExtractedImage } from "./extracted-image";

/** What the editor is working on: a new explanation (no id) or an edit. */
export interface ExplanationDraft {
  id?: string;
  block_index: number;
  char_offset: number;
  body: string;
}

function Runs({ runs }: { runs: ExplanationRun[] }) {
  return (
    <>
      {runs.map((run, i) =>
        run.bold ? (
          <strong key={i} className="font-extrabold">
            {run.text}
          </strong>
        ) : (
          <span key={i}>{run.text}</span>
        ),
      )}
    </>
  );
}

/** An explanation's body, from the shared parser (the phone uses it too). */
export function ExplanationBody({ body }: { body: string }) {
  const nodes = parseExplanation(body);
  return (
    <div className="flex flex-col gap-[6px]">
      {nodes.map((node, i) => {
        if (node.kind === "image") {
          return <ExtractedImage key={i} path={node.path} />;
        }
        if (node.kind === "bullet") {
          return (
            <p key={i} className="m-0 flex gap-[6px]">
              <span aria-hidden="true">•</span>
              <span>
                <Runs runs={node.runs} />
              </span>
            </p>
          );
        }
        return (
          <p key={i} className="m-0">
            <Runs runs={node.runs} />
          </p>
        );
      })}
    </div>
  );
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export function ExplanationEditor({
  draft,
  onSave,
  onCancel,
  onUploadImage,
}: {
  draft: ExplanationDraft;
  onSave: (body: string) => Promise<boolean>;
  onCancel: () => void;
  /** Uploads an image for this lesson's explanations; its storage path. */
  onUploadImage: (file: File) => Promise<string | null>;
}) {
  const { t } = useI18n();
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  /** Wraps the selection in ** (or puts an empty pair at the caret). */
  function bold() {
    const el = area.current;
    if (!el) return;
    const { selectionStart: from, selectionEnd: to } = el;
    const next = `${body.slice(0, from)}**${body.slice(from, to)}**${body.slice(to)}`;
    setBody(next);
    requestAnimationFrame(() => el.setSelectionRange(from + 2, to + 2));
  }

  /** Starts the caret's line as a bullet. */
  function bullet() {
    const el = area.current;
    const at = el?.selectionStart ?? body.length;
    const lineStart = body.lastIndexOf("\n", at - 1) + 1;
    if (body.startsWith("- ", lineStart)) return;
    setBody(`${body.slice(0, lineStart)}- ${body.slice(lineStart)}`);
  }

  async function addImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!IMAGE_TYPES.includes(file.type)) {
      setError(t("lesson.explanations.imageType"));
      return;
    }
    setError(null);
    setBusy(true);
    const path = await onUploadImage(file);
    setBusy(false);
    if (path) setBody((current) => withImage(current, path));
    else setError(t("lesson.explanations.imageFailed"));
  }

  async function save() {
    if (!body.trim()) return;
    setBusy(true);
    const ok = await onSave(body);
    setBusy(false);
    if (!ok) setError(t("lesson.explanations.saveFailed"));
  }

  const toolButton =
    "rounded-[6px] border border-border bg-background px-[8px] py-[2px] text-[12px] font-bold hover:bg-muted disabled:opacity-50";

  return (
    <div data-explanation-editor="" className="flex flex-col gap-[6px]">
      <div className="flex flex-wrap gap-[4px]">
        <button type="button" className={toolButton} onClick={bold} disabled={busy}>
          {t("lesson.explanations.bold")}
        </button>
        <button type="button" className={toolButton} onClick={bullet} disabled={busy}>
          {t("lesson.explanations.bullet")}
        </button>
        <button
          type="button"
          className={toolButton}
          onClick={() => fileInput.current?.click()}
          disabled={busy}
        >
          {t("lesson.explanations.addImage")}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={IMAGE_TYPES.join(",")}
          aria-label={t("lesson.explanations.addImage")}
          className="hidden"
          onChange={(event) => void addImage(event)}
        />
      </div>
      <textarea
        ref={area}
        aria-label={t("lesson.explanations.open")}
        placeholder={t("lesson.explanations.placeholder")}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        rows={4}
        // The sheet's tools must not see typing or clicks in here.
        onKeyDown={(event) => event.stopPropagation()}
        className="w-full resize-y rounded-[6px] border border-border bg-background p-[6px] text-[13px] leading-[19px] text-foreground"
      />
      {busy && <p className="m-0 text-[12px] text-muted-foreground">{t("common.saving")}</p>}
      {error && (
        <p role="alert" className="m-0 text-[12px] text-danger">
          {error}
        </p>
      )}
      {body.trim() && (
        <div aria-label={t("lesson.explanations.preview")} className="opacity-90">
          <ExplanationBody body={body} />
        </div>
      )}
      <div className="flex gap-[6px]">
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy || !body.trim()}
          className="rounded-[6px] bg-foreground px-[10px] py-[3px] text-[12px] font-bold text-background disabled:opacity-50"
        >
          {t("lesson.explanations.save")}
        </button>
        <button type="button" onClick={onCancel} className={toolButton}>
          {t("lesson.explanations.cancel")}
        </button>
      </div>
    </div>
  );
}

/**
 * The panel that opens under a line: set back behind the text (a darker
 * fill and a soft shadow at its top edge), full sheet width, in sheet units
 * so it scales with the sheet. Holds every open explanation of that line,
 * and the editor when an admin is writing one there.
 */
export function ExplanationPanel({
  panelKey,
  explanations,
  draft,
  isAdmin,
  onEdit,
  onDelete,
  onSaveDraft,
  onCancelDraft,
  onUploadImage,
}: {
  panelKey: string;
  explanations: Explanation[];
  /** The editor, when it is open on this line. */
  draft: ExplanationDraft | null;
  isAdmin: boolean;
  onEdit: (explanation: Explanation) => void;
  onDelete: (explanation: Explanation) => void;
  onSaveDraft: (body: string) => Promise<boolean>;
  onCancelDraft: () => void;
  onUploadImage: (file: File) => Promise<string | null>;
}) {
  const { t } = useI18n();
  return (
    <div
      data-panel={panelKey}
      role="region"
      aria-label={t("lesson.explanations.open")}
      // Nothing drawn or marked starts on a panel.
      onPointerDown={(event) => event.stopPropagation()}
      // Above the sheet's ink layer, so no ink can ever lie over it.
      className="relative z-[1] my-[6px] flex flex-col gap-[10px] rounded-[8px] bg-recessed px-[12px] py-[10px] text-[14px] leading-[21px] font-medium text-foreground shadow-[inset_0_7px_8px_-7px_rgba(0,0,0,0.22)] select-text"
    >
      {explanations.map((explanation) =>
        draft?.id === explanation.id ? null : (
          <div key={explanation.id} data-explanation={explanation.id} className="relative">
            <ExplanationBody body={explanation.body} />
            {isAdmin && (
              <div className="mt-[4px] flex gap-[8px] text-[12px] font-bold text-muted-foreground">
                <button
                  type="button"
                  className="hover:text-foreground"
                  onClick={() => onEdit(explanation)}
                >
                  {t("lesson.explanations.edit")}
                </button>
                <button
                  type="button"
                  className="hover:text-danger"
                  onClick={() => onDelete(explanation)}
                >
                  {t("lesson.explanations.delete")}
                </button>
              </div>
            )}
          </div>
        ),
      )}
      {draft && (
        <ExplanationEditor
          key={draft.id ?? "new"}
          draft={draft}
          onSave={onSaveDraft}
          onCancel={onCancelDraft}
          onUploadImage={onUploadImage}
        />
      )}
    </div>
  );
}
