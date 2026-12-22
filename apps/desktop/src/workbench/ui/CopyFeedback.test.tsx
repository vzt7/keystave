import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { COPY_FEEDBACK_MS } from "../core/clipboard.ts";
import { t } from "../core/i18n.ts";
import { CopyFallback, CopyFeedback, useCopyFeedback } from "./CopyFeedback.tsx";

const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function setClipboard(writeText?: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: writeText && { writeText },
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (original) Object.defineProperty(navigator, "clipboard", original);
  else Reflect.deleteProperty(navigator, "clipboard");
});

function Actions({ scope }: { scope: string }) {
  const { copy, copiedKind, manual } = useCopyFeedback(scope);
  return (
    <>
      {["Command", "Prompt"].map(kind => (
        <button key={kind} onClick={() => void copy(kind, scope + "/" + kind)}>
          <CopyFeedback copied={copiedKind === kind} label={kind} icon={kind === "Command"} />
        </button>
      ))}
      {manual && <CopyFallback text={manual.text} />}
    </>
  );
}

test("only a completed write changes the label, keeps focus and resets from the last success", async () => {
  vi.useFakeTimers();
  let finish!: () => void;
  setClipboard(() => new Promise<void>(resolve => { finish = resolve; }));
  const ui = render(<Actions scope="A" />);
  const button = ui.getByRole("button", { name: "Command" });
  button.focus();
  fireEvent.click(button);
  expect(button.textContent).toBe("Command");
  await act(async () => finish());
  expect(ui.getByRole("button", { name: t("copy.done") })).toBe(button);
  expect(document.activeElement).toBe(button);
  act(() => vi.advanceTimersByTime(COPY_FEEDBACK_MS - 1));
  fireEvent.click(button);
  await act(async () => finish());
  act(() => vi.advanceTimersByTime(COPY_FEEDBACK_MS - 1));
  expect(button.textContent).toBe(t("copy.done"));
  act(() => vi.advanceTimersByTime(1));
  expect(button.textContent).toBe("Command");
});

test("a delayed result cannot overwrite another action or a reopened target", async () => {
  const pending: Array<{ resolve: () => void; reject: () => void }> = [];
  setClipboard(() => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })));
  const ui = render(<Actions scope="A" />);
  const [command, prompt] = ui.getAllByRole("button");
  fireEvent.click(command!);
  fireEvent.click(prompt!);
  await act(async () => pending[1]!.reject());
  await act(async () => pending[0]!.resolve());
  expect((ui.getByRole("textbox") as HTMLTextAreaElement).value).toBe("A/Prompt");
  expect(command!.textContent).toBe("Command");
  fireEvent.click(command!);
  ui.rerender(<Actions scope="B" />);
  ui.rerender(<Actions scope="A" />);
  await act(async () => pending[2]!.reject());
  expect(ui.queryByRole("alert")).toBeNull();
  expect(ui.queryByRole("textbox")).toBeNull();
});

test("a missing clipboard leaves selectable text and permits a successful retry", async () => {
  setClipboard();
  const ui = render(<Actions scope="A" />);
  const button = ui.getByRole("button", { name: "Prompt" });
  await act(async () => { fireEvent.click(button); });
  expect(button.textContent).toBe("Prompt");
  const field = ui.getByRole("textbox") as HTMLTextAreaElement;
  field.focus();
  expect(field.value).toBe("A/Prompt");
  expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
  setClipboard(async () => {});
  await act(async () => { fireEvent.click(button); });
  expect(ui.queryByRole("textbox")).toBeNull();
  expect(button.textContent).toBe(t("copy.done"));
});
