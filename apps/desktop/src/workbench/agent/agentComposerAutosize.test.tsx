// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { autosizeAgentComposer } from "./agentComposer.ts";
import { COMPOSER_FOCUSED_MIN_PX, COMPOSER_MAX_PX } from "./agentComposerModel.ts";
import { initAgentPanelInteractions } from "./agentInteractions.ts";
import { resetAgentAreaFocusTrackingForTest } from "./agentPanel.ts";

const originalResizeObserver = globalThis.ResizeObserver;
const originalScrollHeightDesc = Object.getOwnPropertyDescriptor(
  HTMLTextAreaElement.prototype,
  "scrollHeight",
);
const originalClientHeightDesc = Object.getOwnPropertyDescriptor(
  HTMLTextAreaElement.prototype,
  "clientHeight",
);

interface TextareaMetricsState {
  width: number;
  scrollHeightOverride: number | null;
}

function getMirrorTextarea(): HTMLTextAreaElement | null {
  return document.body.querySelector('textarea[aria-hidden="true"]');
}

function mountComposerDom(): HTMLTextAreaElement {
  document.body.innerHTML = `
    <div id="agent-panel-view" data-byok-ready="true">
      <div class="ap-feed" id="agent-chat-feed"></div>
      <div class="ap-composer">
        <div class="ap-popover" id="agent-composer-popover"></div>
        <div class="ap-composer-box">
          <div class="ap-context-bar empty" id="agent-context-bar"></div>
          <textarea id="agent-composer-input" rows="1"></textarea>
          <div class="ap-composer-foot"></div>
        </div>
      </div>
    </div>
  `;
  return document.getElementById("agent-composer-input") as HTMLTextAreaElement;
}

function installMetricsMock(
  input: HTMLTextAreaElement,
  state: TextareaMetricsState,
  computeHeight: (el: HTMLTextAreaElement, widthPx: number) => number,
) {
  Object.defineProperty(input, "clientWidth", {
    configurable: true,
    get: () => state.width,
  });

  Object.defineProperty(HTMLTextAreaElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      if (this === input) {
        const parsed = Number.parseFloat(this.style.height);
        return Number.isFinite(parsed) ? parsed : 24;
      }
      return 0;
    },
  });

  Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      if (this.getAttribute("aria-hidden") === "true") {
        const w = Number.parseFloat(this.style.width) || state.width;
        return computeHeight(this, w);
      }
      if (this === input) {
        if (state.scrollHeightOverride !== null) {
          return state.scrollHeightOverride;
        }
        return Math.max(this.clientHeight, computeHeight(this, state.width));
      }
      return 0;
    },
  });

  const realGetComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element) => {
    const base = realGetComputedStyle(el);
    if (el !== input) return base;
    // Simulate WebKit CSSOM returning empty `font` shorthand when `tabular-nums` is inherited.
    return new Proxy(base, {
      get(target, prop) {
        switch (prop) {
          case "font":
            return "";
          case "fontFamily":
            return '"Plus Jakarta Sans", "PingFang SC", sans-serif';
          case "fontSize":
            return "15.5px";
          case "fontWeight":
            return "400";
          case "fontStyle":
            return "normal";
          case "fontStretch":
            return "100%";
          case "fontVariantNumeric":
            return "tabular-nums";
          case "fontOpticalSizing":
            return "auto";
          case "fontKerning":
            return "auto";
          case "lineHeight":
            return "24px";
          case "letterSpacing":
            return "normal";
          case "boxSizing":
            return "border-box";
          case "paddingTop":
          case "paddingRight":
          case "paddingBottom":
          case "paddingLeft":
            return "0px";
          case "whiteSpace":
            return "pre-wrap";
          case "wordBreak":
            return "normal";
          case "overflowWrap":
            return "break-word";
          case "tabSize":
            return "8";
          case "textIndent":
            return "0px";
          case "textTransform":
            return "none";
          default: {
            const val = Reflect.get(target, prop, target);
            return typeof val === "function" ? val.bind(target) : val;
          }
        }
      },
    });
  });
}

beforeEach(() => {
  resetAgentAreaFocusTrackingForTest();
});

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.ResizeObserver = originalResizeObserver;
  if (originalScrollHeightDesc) {
    Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", originalScrollHeightDesc);
  } else {
    delete (HTMLTextAreaElement.prototype as unknown as Record<string, unknown>).scrollHeight;
  }
  if (originalClientHeightDesc) {
    Object.defineProperty(HTMLTextAreaElement.prototype, "clientHeight", originalClientHeightDesc);
  } else {
    delete (HTMLTextAreaElement.prototype as unknown as Record<string, unknown>).clientHeight;
  }
  resetAgentAreaFocusTrackingForTest();
  document.body.replaceChildren();
});

test("autosizeAgentComposer syncs explicit font longhands onto the mirror even when cs.font is empty", () => {
  const input = mountComposerDom();
  const state: TextareaMetricsState = { width: 320, scrollHeightOverride: null };
  installMetricsMock(input, state, (el) => {
    const lines = Math.max(1, el.value.split("\n").length);
    return lines * 24;
  });

  input.value = Array.from({ length: 10 }, (_, i) => `Line ${i + 1}`).join("\n");
  autosizeAgentComposer(input, true);

  const mirror = getMirrorTextarea();
  expect(mirror).not.toBeNull();
  expect(mirror!.style.width).toBe("320px");
  expect(mirror!.style.fontFamily).toContain("Plus Jakarta Sans");
  expect(mirror!.style.fontSize).toBe("15.5px");
  expect(mirror!.style.lineHeight).toBe("24px");
  expect(mirror!.style.fontVariantNumeric).toBe("tabular-nums");
  expect(mirror!.style.overflowWrap).toBe("break-word");
  expect(mirror!.style.borderStyle).toBe("none");

  expect(input.style.height).toBe(`${COMPOSER_MAX_PX}px`);
  expect(input.style.overflowY).toBe("auto");

  // Clearing the draft restores height and returns overflowY to hidden.
  input.value = "";
  autosizeAgentComposer(input, true);
  expect(input.style.height).toBe(`${COMPOSER_FOCUSED_MIN_PX}px`);
  expect(input.style.overflowY).toBe("hidden");
});

test("autosizeAgentComposer falls back to live scrollHeight overflow and unlocks scrolling", () => {
  const input = mountComposerDom();
  const state: TextareaMetricsState = { width: 320, scrollHeightOverride: 192 };
  installMetricsMock(input, state, () => 120);

  input.value = "Long soft-wrapped paragraph";
  autosizeAgentComposer(input, true);

  expect(input.style.height).toBe(`${COMPOSER_MAX_PX}px`);
  expect(input.style.overflowY).toBe("auto");
});

test("autosizeAgentComposer skips mirror sizing when clientWidth is 0", () => {
  const input = mountComposerDom();
  const state: TextareaMetricsState = { width: 0, scrollHeightOverride: 0 };
  installMetricsMock(input, state, () => 400);

  const existingMirror = getMirrorTextarea();
  if (existingMirror) existingMirror.style.width = "320px";

  input.value = "Draft while hidden";
  autosizeAgentComposer(input, true);

  expect(input.style.height).toBe(`${COMPOSER_FOCUSED_MIN_PX}px`);
  expect(input.style.overflowY).toBe("hidden");
  const mirror = getMirrorTextarea();
  if (mirror) {
    expect(mirror.style.width).not.toBe("0px");
  }
});

test("initAgentPanelInteractions re-fits composer only when its width changes", () => {
  const input = mountComposerDom();
  const state: TextareaMetricsState = { width: 440, scrollHeightOverride: null };
  installMetricsMock(input, state, (_el, widthPx) => (widthPx < 300 ? 216 : 120));

  const observers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = [];
  class MockResizeObserver implements ResizeObserver {
    readonly #entry: { callback: ResizeObserverCallback; targets: Element[] };
    constructor(callback: ResizeObserverCallback) {
      this.#entry = { callback, targets: [] };
      observers.push(this.#entry);
    }
    observe(target: Element) {
      this.#entry.targets.push(target);
    }
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = MockResizeObserver;

  initAgentPanelInteractions();
  const inputObserver = observers.find((o) => o.targets.includes(input));
  expect(inputObserver).toBeDefined();

  input.value = "Wrapped multi-line draft";
  autosizeAgentComposer(input, true);
  expect(input.style.height).toBe("120px");
  expect(input.style.overflowY).toBe("hidden");

  // Height-only ResizeObserver ticks with unchanged clientWidth do not re-measure.
  const callsBeforeSameWidth = vi.mocked(window.getComputedStyle).mock.calls.length;
  inputObserver!.callback([], {} as ResizeObserver);
  expect(vi.mocked(window.getComputedStyle).mock.calls.length).toBe(callsBeforeSameWidth);

  // Narrowing the container width re-measures and enables vertical scrolling.
  state.width = 240;
  inputObserver!.callback([], {} as ResizeObserver);
  expect(input.style.height).toBe(`${COMPOSER_MAX_PX}px`);
  expect(input.style.overflowY).toBe("auto");
});
