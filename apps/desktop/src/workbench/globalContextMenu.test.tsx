import { afterEach, beforeEach, expect, test } from "vitest";
import { shouldAllowNativeContextMenu, wireOutsideClickDismissal } from "./globalInput.ts";

function dispatchContextMenu(
  target: EventTarget,
  opts: { clientX?: number; clientY?: number } = {},
): MouseEvent {
  const ev = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: opts.clientX ?? 24,
    clientY: opts.clientY ?? 24,
  });
  target.dispatchEvent(ev);
  return ev;
}

beforeEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = `
    <header class="ks-topbar" id="topbar">
      <button type="button" id="top-btn">Open</button>
    </header>
    <nav class="ks-ribbon" id="ks-ribbon"></nav>
    <main id="ks-workspace">
      <div id="blank-chrome">Chrome Area</div>
      <div id="cm-host" class="cm-editor">
        <div class="cm-gutters"><div class="cm-gutterElement">1</div></div>
        <div class="cm-content" contenteditable="true">Markdown body</div>
      </div>
      <input id="text-input" value="hello" />
      <input id="search-input" type="search" value="query" />
      <input id="password-input" type="password" value="secret" />
      <input id="range-input" type="range" min="0" max="10" value="5" />
      <input id="checkbox-input" type="checkbox" />
      <textarea id="composer-input">prompt</textarea>
      <div id="rich-editable" contenteditable="true">editable div</div>
      <div id="non-editable-child" contenteditable="false">locked div</div>
      <div id="opt-in-box" data-allow-native-contextmenu="true">Opted in</div>
      <p id="reply-prose">Selectable assistant reply text</p>
      <p id="other-prose">Unselected sibling paragraph</p>
    </main>
  `;
  wireOutsideClickDismissal();
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

test("suppresses native WebView contextmenu on app chrome, non-text inputs, and CodeMirror gutters", () => {
  const blockedTargets = [
    document.getElementById("topbar")!,
    document.getElementById("ks-ribbon")!,
    document.getElementById("top-btn")!,
    document.getElementById("blank-chrome")!,
    document.getElementById("range-input")!,
    document.getElementById("checkbox-input")!,
    document.getElementById("non-editable-child")!,
    document.querySelector(".cm-gutters")!,
    document.querySelector(".cm-gutterElement")!,
  ];

  for (const el of blockedTargets) {
    const ev = dispatchContextMenu(el);
    expect(ev.defaultPrevented, el.id || el.className).toBe(true);
  }
});

test("preserves native contextmenu on editable inputs, CodeMirror content, contenteditable, and explicit opt-in", () => {
  const allowedTargets = [
    document.getElementById("text-input")!,
    document.getElementById("search-input")!,
    document.getElementById("password-input")!,
    document.getElementById("composer-input")!,
    document.querySelector(".cm-content")!,
    document.getElementById("rich-editable")!,
    document.getElementById("opt-in-box")!,
  ];

  for (const el of allowedTargets) {
    const ev = dispatchContextMenu(el);
    expect(ev.defaultPrevented, el.id || el.className).toBe(false);
    expect(shouldAllowNativeContextMenu(ev)).toBe(true);
  }
});

test("preserves native contextmenu only when right-click lands on a non-empty selection and never leaks to ancestor chrome", () => {
  const replyEl = document.getElementById("reply-prose")!;
  const otherEl = document.getElementById("other-prose")!;
  const workspaceEl = document.getElementById("ks-workspace")!;
  const topbarEl = document.getElementById("topbar")!;
  const textNode = replyEl.firstChild!;

  // Collapsed selection -> blocked
  const collapsed = document.createRange();
  collapsed.setStart(textNode, 0);
  collapsed.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(collapsed);
  expect(dispatchContextMenu(replyEl).defaultPrevented).toBe(true);

  // Non-empty selection with layout rects (real browser path)
  const rangeWithRects = document.createRange();
  rangeWithRects.setStart(textNode, 0);
  rangeWithRects.setEnd(textNode, 10);
  rangeWithRects.getClientRects = () =>
    [new DOMRect(100, 200, 120, 20)] as unknown as DOMRectList;
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(rangeWithRects);

  expect(dispatchContextMenu(replyEl, { clientX: 150, clientY: 210 }).defaultPrevented).toBe(false);
  expect(dispatchContextMenu(replyEl, { clientX: 300, clientY: 210 }).defaultPrevented).toBe(true);
  expect(dispatchContextMenu(otherEl, { clientX: 150, clientY: 210 }).defaultPrevented).toBe(true);
  expect(dispatchContextMenu(workspaceEl, { clientX: 20, clientY: 20 }).defaultPrevented).toBe(true);
  expect(dispatchContextMenu(topbarEl, { clientX: 20, clientY: 10 }).defaultPrevented).toBe(true);

  // Non-empty selection without layout rects (headless fallback)
  const rangeNoRects = document.createRange();
  rangeNoRects.setStart(textNode, 0);
  rangeNoRects.setEnd(textNode, 10);
  rangeNoRects.getClientRects = () => [] as unknown as DOMRectList;
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(rangeNoRects);

  expect(dispatchContextMenu(replyEl).defaultPrevented).toBe(false);
  expect(dispatchContextMenu(workspaceEl).defaultPrevented).toBe(true);
  expect(dispatchContextMenu(topbarEl).defaultPrevented).toBe(true);
});
