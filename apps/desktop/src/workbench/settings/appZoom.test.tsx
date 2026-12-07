// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test } from "vitest";
import { wb } from "../core/state.ts";
import { wireGlobalShortcuts } from "../globalInput.ts";
import {
  APP_ZOOM_STORAGE_KEY,
  appZoomStore,
  resetAppZoomForTest,
} from "./appZoom.ts";

let wired = false;

beforeEach(() => {
  if (!wired) {
    wireGlobalShortcuts();
    wired = true;
  }
  resetAppZoomForTest();
  document.body.replaceChildren();
  wb.activeStageMode = "preview";
  wb.actionConfirmModalState = { ...wb.actionConfirmModalState, isOpen: false };
});

afterEach(() => {
  resetAppZoomForTest();
  document.body.replaceChildren();
});

test("Cmd/Ctrl +, -, 0 zoom the app UI globally and Cmd+0 resets UI zoom before canvas fit", () => {
  const zoomInEv = new KeyboardEvent("keydown", {
    key: "=",
    code: "Equal",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(zoomInEv);
  expect(zoomInEv.defaultPrevented).toBe(true);
  expect(appZoomStore.getState().factor).toBe(1.1);
  expect(window.localStorage.getItem(APP_ZOOM_STORAGE_KEY)).toBe("1.1");
  expect(document.documentElement.dataset.appZoomed).toBe("true");
  expect(document.documentElement.style.getPropertyValue("zoom")).toBe("1.1");

  const zoomInAgain = new KeyboardEvent("keydown", {
    key: "+",
    code: "Equal",
    ctrlKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(zoomInAgain);
  expect(zoomInAgain.defaultPrevented).toBe(true);
  expect(appZoomStore.getState().factor).toBe(1.25);

  const zoomOutEv = new KeyboardEvent("keydown", {
    key: "-",
    code: "Minus",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(zoomOutEv);
  expect(zoomOutEv.defaultPrevented).toBe(true);
  expect(appZoomStore.getState().factor).toBe(1.1);

  // Even on the canvas stage, Cmd+0 resets non-100% UI zoom first instead of leaving the user zoomed.
  wb.activeStageMode = "canvas";
  const resetZoomEv = new KeyboardEvent("keydown", {
    key: "0",
    code: "Digit0",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(resetZoomEv);
  expect(resetZoomEv.defaultPrevented).toBe(true);
  expect(appZoomStore.getState().factor).toBe(1.0);
  expect(document.documentElement.dataset.appZoomed).toBe("false");
  expect(document.documentElement.style.getPropertyValue("zoom")).toBe("");
  expect(window.localStorage.getItem(APP_ZOOM_STORAGE_KEY)).toBeNull();

  // At 100% UI zoom on the canvas stage, Cmd+0 still handles canvas fit cleanly without changing UI zoom.
  const canvasFitEv = new KeyboardEvent("keydown", {
    key: "0",
    code: "Digit0",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  window.dispatchEvent(canvasFitEv);
  expect(canvasFitEv.defaultPrevented).toBe(true);
  expect(appZoomStore.getState().factor).toBe(1.0);
});

test("Cmd/Ctrl + and - still work when typing inside an input or CodeMirror editor", () => {
  const input = document.createElement("input");
  document.body.append(input);
  input.focus();

  const ev = new KeyboardEvent("keydown", {
    key: "=",
    code: "Equal",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  });
  input.dispatchEvent(ev);
  expect(ev.defaultPrevented).toBe(true);
  expect(appZoomStore.getState().factor).toBe(1.1);
});
