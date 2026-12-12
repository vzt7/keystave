import { afterEach, expect, test } from "vitest";
import {
  computeHudTooltipPosition,
  HUD_TOOLTIP_ID,
  hideHudTooltip,
  shouldShowHudTooltip,
  wireHudTooltips,
} from "./hudTooltip.ts";

let disposeTooltip: (() => void) | null = null;

afterEach(() => {
  disposeTooltip?.();
  disposeTooltip = null;
  hideHudTooltip(document);
  document.body.innerHTML = "";
});

function createTooltipHost(): HTMLElement {
  const tip = document.createElement("div");
  tip.id = HUD_TOOLTIP_ID;
  tip.className = "ks-hud-tooltip";
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("aria-hidden", "true");
  Object.defineProperty(tip, "offsetWidth", { value: 180, configurable: true });
  Object.defineProperty(tip, "offsetHeight", { value: 32, configurable: true });
  document.body.appendChild(tip);
  return tip;
}

test("computeHudTooltipPosition prefers above centered, clamps horizontally, and flips below near top edge", () => {
  const above = computeHudTooltipPosition({
    anchorRect: { left: 400, right: 500, top: 200, bottom: 224, width: 100, height: 24 },
    tipWidth: 180,
    tipHeight: 32,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  expect(above).toEqual({ left: 360, top: 161, placement: "above" });

  const clampedLeft = computeHudTooltipPosition({
    anchorRect: { left: 4, right: 44, top: 200, bottom: 224, width: 40, height: 24 },
    tipWidth: 180,
    tipHeight: 32,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  expect(clampedLeft).toEqual({ left: 10, top: 161, placement: "above" });

  const clampedRight = computeHudTooltipPosition({
    anchorRect: { left: 1220, right: 1270, top: 200, bottom: 224, width: 50, height: 24 },
    tipWidth: 180,
    tipHeight: 32,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  expect(clampedRight).toEqual({ left: 1090, top: 161, placement: "above" });

  const flippedBelow = computeHudTooltipPosition({
    anchorRect: { left: 400, right: 500, top: 12, bottom: 36, width: 100, height: 24 },
    tipWidth: 180,
    tipHeight: 32,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  expect(flippedBelow).toEqual({ left: 360, top: 43, placement: "below" });
});

test("shouldShowHudTooltip enforces text presence and always vs overflow modes", () => {
  expect(shouldShowHudTooltip({ text: "   ", mode: "always", overflowing: true })).toBe(false);
  expect(shouldShowHudTooltip({ text: "cases/2025-q3-bridge-loan.md", mode: "always", overflowing: false })).toBe(
    true,
  );
  expect(shouldShowHudTooltip({ text: "@Alice", mode: "overflow", overflowing: false })).toBe(false);
  expect(shouldShowHudTooltip({ text: "@Alice", mode: "overflow", overflowing: true })).toBe(true);
});

test("wireHudTooltips shows instant tooltip for always mode, stashes native title, and hides on mouseout/scroll/Escape", () => {
  const tip = createTooltipHost();
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ap-ref ref-doc";
  btn.setAttribute("title", "sources/2025-q3-bridge-loan.md");
  btn.setAttribute("data-ks-tooltip", "sources/2025-q3-bridge-loan.md");
  btn.setAttribute("data-ks-tooltip-mode", "always");
  btn.setAttribute("data-ks-tooltip-mono", "true");
  btn.getBoundingClientRect = () =>
    ({ left: 300, right: 440, top: 180, bottom: 204, width: 140, height: 24 }) as DOMRect;
  const label = document.createElement("span");
  label.className = "ap-ref-text";
  label.textContent = "2025-q3-bridge-loan.md";
  btn.appendChild(label);
  document.body.appendChild(btn);

  disposeTooltip = wireHudTooltips(document);

  label.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  expect(tip.textContent).toBe("sources/2025-q3-bridge-loan.md");
  expect(tip.getAttribute("data-mono")).toBe("true");
  expect(tip.getAttribute("data-placement")).toBe("above");
  expect(tip.getAttribute("aria-hidden")).toBe("false");
  expect(btn.hasAttribute("title")).toBe(false);

  // Moving between child spans inside the same anchor keeps tooltip visible.
  label.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: btn }));
  expect(tip.classList.contains("visible")).toBe(true);

  // Moving outside restores native title and hides tooltip.
  btn.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  expect(tip.classList.contains("visible")).toBe(false);
  expect(tip.getAttribute("aria-hidden")).toBe("true");
  expect(btn.getAttribute("title")).toBe("sources/2025-q3-bridge-loan.md");

  // Scroll dismisses an open tooltip and restores title.
  btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  document.dispatchEvent(new Event("scroll", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(false);
  expect(btn.getAttribute("title")).toBe("sources/2025-q3-bridge-loan.md");

  // Escape dismisses an open tooltip and restores title.
  btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(false);
  expect(btn.getAttribute("title")).toBe("sources/2025-q3-bridge-loan.md");
});

test("wireHudTooltips shows overflow-mode tooltip only when text overflows and supports keyboard focus", () => {
  const tip = createTooltipHost();
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ap-ref ref-entity";
  btn.setAttribute("data-ks-tooltip", "@VeryLongOrganizationName");
  btn.setAttribute("data-ks-tooltip-mode", "overflow");
  btn.getBoundingClientRect = () =>
    ({ left: 200, right: 320, top: 150, bottom: 174, width: 120, height: 24 }) as DOMRect;
  const label = document.createElement("span");
  label.className = "ap-ref-text";
  label.textContent = "@VeryLongOrganizationName";
  Object.defineProperty(btn, "scrollWidth", { value: 120, configurable: true });
  Object.defineProperty(btn, "clientWidth", { value: 120, configurable: true });
  Object.defineProperty(label, "scrollWidth", { value: 100, configurable: true });
  Object.defineProperty(label, "clientWidth", { value: 100, configurable: true });
  btn.appendChild(label);
  document.body.appendChild(btn);

  disposeTooltip = wireHudTooltips(document);

  // Not overflowing: stays hidden.
  btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(false);

  // Overflowing inner span: shows on hover and keyboard focus.
  Object.defineProperty(label, "scrollWidth", { value: 190, configurable: true });
  btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  expect(tip.textContent).toBe("@VeryLongOrganizationName");
  expect(tip.getAttribute("data-mono")).toBe("false");

  btn.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  expect(tip.classList.contains("visible")).toBe(false);

  btn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  btn.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
  expect(tip.classList.contains("visible")).toBe(false);
});
