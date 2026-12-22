import { useLayoutEffect, useRef, useState } from "react";
import { Icon } from "#components/icon";
import { Textarea } from "#components/ui/textarea";
import { COPY_FEEDBACK_MS, writeClipboardText } from "../core/clipboard.ts";
import { t } from "../core/i18n.ts";

type Feedback =
  | { kind: string; state: "pending" | "copied" }
  | { kind: string; state: "manual"; text: string; canFocus: boolean };

/** Use a stable scope that changes when the displayed payload or its owner changes. */
export function useCopyFeedback(scope: unknown) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    setFeedback(null);
    return () => {
      ++request.current;
      clearTimeout(timer.current);
    };
  }, [scope]);

  async function copy(kind: string, text: string) {
    if (!text) return;
    const seq = ++request.current;
    const focus = document.activeElement;
    clearTimeout(timer.current);
    setFeedback({ kind, state: "pending" });
    const ok = await writeClipboardText(text);
    if (seq !== request.current) return;
    if (!ok) {
      setFeedback({ kind, state: "manual", text, canFocus: document.activeElement === focus });
      return;
    }
    setFeedback({ kind, state: "copied" });
    timer.current = setTimeout(() => setFeedback(null), COPY_FEEDBACK_MS);
  }

  return {
    copy,
    pendingKind: feedback?.state === "pending" ? feedback.kind : null,
    copiedKind: feedback?.state === "copied" ? feedback.kind : null,
    manual: feedback?.state === "manual" ? feedback : null,
    dismissManual: () => setFeedback(current => current?.state === "manual" ? null : current),
  };
}

/** Use when the source is generated or cannot already be selected. */
export function CopyFallback({ text }: { text: string }) {
  return (
    <label className="ks-copy-manual">
      <span role="alert">{t("copy.failed")}</span>
      <Textarea
        readOnly
        rows={3}
        value={text}
        onFocus={ev => ev.currentTarget.select()}
        onClick={ev => {
          const field = ev.currentTarget;
          if (field.selectionStart === field.selectionEnd) field.select();
        }}
      />
    </label>
  );
}

export function CopyMark({ copied, showCopy = true }: { copied: boolean; showCopy?: boolean }) {
  return (
    <span className="ks-copy-mark" data-copied={copied} aria-hidden="true">
      {showCopy && <Icon name="copy" />}
      <span className="ks-check-reveal"><Icon name="check" /></span>
    </span>
  );
}

/** Keep the native button and its focus. The two labels share a fixed grid cell. */
export function CopyFeedback({ copied, label, icon = false, labelId }: {
  copied: boolean;
  label: string;
  icon?: boolean;
  labelId?: string;
}) {
  const success = t("copy.done");
  return (
    <span id={labelId} className="ks-copy-feedback" data-copied={copied} aria-live="polite" aria-atomic="true">
      <span className="ks-copy-idle" aria-hidden={copied}>
        {icon && <Icon name="copy" />}
        <span data-label={label}>{copied ? null : label}</span>
      </span>
      <span className="ks-copy-result" aria-hidden={!copied}>
        <CopyMark copied={copied} showCopy={false} />
        <span data-label={success}>{copied ? success : null}</span>
      </span>
    </span>
  );
}
