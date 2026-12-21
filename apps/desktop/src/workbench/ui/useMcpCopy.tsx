import { useLayoutEffect, useRef, useState } from "react";
import { Textarea } from "#components/ui/textarea";
import { showToast } from "../core/dom.ts";
import { t } from "../core/i18n.ts";

/** Display the exact attempted payload for manual copying, including generated prompts. */
export function useMcpCopy(scope: string) {
  const [copiedKind, setCopiedKind] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useLayoutEffect(() => {
    setManual("");
    setCopiedKind(null);
    return () => {
      ++request.current;
      clearTimeout(timer.current);
    };
  }, [scope]);

  const copy = async (kind: string, text: string) => {
    const seq = ++request.current;
    clearTimeout(timer.current);
    setCopiedKind(null);
    setManual("");
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (seq === request.current) setManual(text);
      return;
    }
    if (seq !== request.current) return;
    setCopiedKind(kind);
    timer.current = setTimeout(() => setCopiedKind(null), 1400);
    const message = kind === "onboard" ? t("agent.copiedOnboardPrompt")
      : kind === "prompt" ? t("agent.copiedPrompt") : t("agent.copied");
    showToast(message, kind === "prompt" ? "PROMPT" : "MCP");
  };

  const fallback = manual && (
    <label className="flex min-w-0 flex-col gap-1 text-xs">
      <span role="alert">{t("onboarding.copyFailed")}</span>
      <Textarea readOnly rows={3} value={manual} onFocus={(event) => event.currentTarget.select()} />
    </label>
  );
  return { copy, copiedKind, fallback };
}
