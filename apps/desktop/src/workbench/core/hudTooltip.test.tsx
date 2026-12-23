import { afterEach, expect, test, vi } from "vitest";
import {
  computeHudTooltipPosition,
  type HudTooltipAction,
  HUD_TOOLTIP_ID,
  hideHudTooltip,
  shouldShowHudTooltip,
  wireHudTooltips,
} from "./hudTooltip.ts";
import { wb } from "./state.ts";

let disposeTooltip: (() => void) | null = null;
const prevSnap = wb.SNAP;
const prevLang = wb.currentLang;

afterEach(() => {
  disposeTooltip?.();
  disposeTooltip = null;
  hideHudTooltip(document);
  vi.useRealTimers();
  document.body.innerHTML = "";
  wb.SNAP = prevSnap;
  wb.currentLang = prevLang;
});

function createTooltipHost(): HTMLElement {
  const tip = document.createElement("div");
  tip.id = HUD_TOOLTIP_ID;
  tip.className = "ks-hud-tooltip";
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("aria-hidden", "true");
  Object.defineProperty(tip, "offsetWidth", { value: 260, configurable: true });
  Object.defineProperty(tip, "offsetHeight", { value: 96, configurable: true });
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
  expect(
    shouldShowHudTooltip({ text: "cases/2025-q3-bridge-loan.md", mode: "always", overflowing: false }),
  ).toBe(true);
  expect(shouldShowHudTooltip({ text: "@Alice", mode: "overflow", overflowing: false })).toBe(false);
  expect(shouldShowHudTooltip({ text: "@Alice", mode: "overflow", overflowing: true })).toBe(true);
});

test("wireHudTooltips renders structured Editorial Obsidian node cards and escapes untrusted content", () => {
  wb.currentLang = "zh";
  wb.SNAP = {
    active_project_id: "proj-card",
    active_branch_id: "main",
    projects: [{ project_id: "proj-card", name: "Demo", mode: "decision_os", case_count: 1 }],
    vault_files: [
      { id: "q3-loan", rel_path: "cases/q3-loan.md", title: "Q3 过桥贷款复盘", kind: "case" },
    ],
    scene: {
      nodes: [
        {
          node_id: "#c-202",
          branch_id: "main",
          case_id: "q3-loan",
          kind: "claim",
          class: "claim",
          status: "falsified",
          content: "立项前提假说（形成于穿透核查之前）<script>alert(1)</script>",
          line_number: 18,
          sources: ['sources/loan-memo.md#L10-L24 "放款纪要"', "sources/extra.md#L1-L4"],
        },
      ],
      edges: [],
    },
  } as any;

  const tip = createTooltipHost();
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ap-ref ref-node st-falsified";
  btn.setAttribute("data-ref-node", "c-202");
  btn.setAttribute("title", "fallback title");
  btn.setAttribute("data-ks-tooltip", "fallback title");
  btn.setAttribute("data-ks-tooltip-mode", "always");
  btn.getBoundingClientRect = () =>
    ({ left: 300, right: 440, top: 240, bottom: 264, width: 140, height: 24 }) as DOMRect;
  const label = document.createElement("span");
  label.className = "ap-ref-text";
  label.textContent = "立项前提假说（形成于穿透核查之…";
  btn.appendChild(label);
  document.body.appendChild(btn);

  disposeTooltip = wireHudTooltips({ root: document, hideDelayMs: 0 });
  label.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

  expect(tip.classList.contains("visible")).toBe(true);
  expect(tip.getAttribute("data-layout")).toBe("card");
  expect(tip.querySelector(".ks-ht-badge.ks-status-chip")?.getAttribute("data-tone")).toBe("falsified");
  expect(tip.querySelector(".ks-ht-status")?.textContent).toBe("已证伪");
  expect(tip.querySelector(".ks-ht-right")?.textContent).toBe("#c-202");
  expect(tip.querySelector(".ks-ht-body")?.textContent).toBe(
    "立项前提假说（形成于穿透核查之前）<script>alert(1)</script>",
  );
  expect(tip.querySelector("script")).toBeNull();
  expect(tip.textContent).not.toContain("用于引用与因果关联");
  expect(tip.textContent).not.toContain("·");

  const metaTexts = [...tip.querySelectorAll(".ks-ht-meta-text")].map((el) => el.textContent);
  const metaSec = [...tip.querySelectorAll(".ks-ht-meta-secondary")].map((el) => el.textContent);
  expect(metaTexts).toEqual(["Q3 过桥贷款复盘", 'sources/loan-memo.md#L10-L24 "放款纪要"']);
  expect(metaSec).toEqual(["q3-loan.md:L18", "+1"]);
});

test("wireHudTooltips renders missing node cards cleanly", () => {
  wb.currentLang = "en";
  wb.SNAP = {
    active_project_id: "proj-missing",
    active_branch_id: "main",
    projects: [],
    vault_files: [],
    scene: { nodes: [], edges: [] },
  } as any;

  const tip = createTooltipHost();
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ap-ref ref-node is-missing";
  btn.setAttribute("data-ref-node", "n-missing");
  btn.setAttribute("data-ks-tooltip", "Node #n-missing not found");
  btn.setAttribute("data-ks-tooltip-mode", "always");
  btn.getBoundingClientRect = () =>
    ({ left: 260, right: 340, top: 200, bottom: 224, width: 80, height: 24 }) as DOMRect;
  document.body.appendChild(btn);

  disposeTooltip = wireHudTooltips({ root: document, hideDelayMs: 0 });
  btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

  expect(tip.getAttribute("data-layout")).toBe("card");
  expect(tip.querySelector(".ks-ht-badge")?.getAttribute("data-tone")).toBe("missing");
  expect(tip.querySelector(".ks-status-chip")).toBeNull();
  expect(tip.querySelector(".ks-ht-badge")?.textContent).toBe("Missing Node");
  expect(tip.querySelector(".ks-ht-right")?.textContent).toBe("#n-missing");
  expect(tip.querySelector(".ks-ht-body")?.textContent).toBe("Node #n-missing not found");
});

test("wireHudTooltips renders structured document & source citation cards and restores native title", () => {
  wb.currentLang = "zh";
  wb.SNAP = {
    active_project_id: "proj-docs",
    active_branch_id: "main",
    projects: [],
    vault_files: [
      {
        id: "2025-q3-bridge-loan",
        rel_path: "sources/2025-q3-bridge-loan.md",
        title: "2025 Q3 过桥贷款尽调纪要",
        kind: "source",
      },
    ],
    scene: { nodes: [], edges: [] },
  } as any;

  const tip = createTooltipHost();
  const docBtn = document.createElement("button");
  docBtn.type = "button";
  docBtn.className = "ap-ref ref-doc";
  docBtn.setAttribute("data-ref-doc", "sources/2025-q3-bridge-loan.md");
  docBtn.setAttribute("title", "sources/2025-q3-bridge-loan.md");
  docBtn.setAttribute("data-ks-tooltip", "sources/2025-q3-bridge-loan.md");
  docBtn.setAttribute("data-ks-tooltip-mode", "always");
  docBtn.setAttribute("data-ks-tooltip-mono", "true");
  docBtn.getBoundingClientRect = () =>
    ({ left: 300, right: 440, top: 180, bottom: 204, width: 140, height: 24 }) as DOMRect;
  const label = document.createElement("span");
  label.className = "ap-ref-text";
  label.textContent = "2025-q3-bridge-loan.md";
  docBtn.appendChild(label);
  document.body.appendChild(docBtn);

  const citeBtn = document.createElement("button");
  citeBtn.type = "button";
  citeBtn.className = "smb-source-chip";
  citeBtn.setAttribute("data-source-raw", 'sources/loan.md#L10-L24 "放款纪要"');
  citeBtn.setAttribute("data-source-node", "c-202");
  citeBtn.setAttribute("data-ks-tooltip", "#c-202 (sources/loan.md)");
  citeBtn.setAttribute("data-ks-tooltip-mode", "always");
  citeBtn.getBoundingClientRect = () =>
    ({ left: 300, right: 440, top: 220, bottom: 244, width: 140, height: 24 }) as DOMRect;
  document.body.appendChild(citeBtn);

  disposeTooltip = wireHudTooltips({ root: document, hideDelayMs: 0 });

  label.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  expect(tip.getAttribute("data-layout")).toBe("card");
  expect(tip.querySelector(".ks-ht-badge")?.getAttribute("data-tone")).toBe("source");
  expect(tip.querySelector(".ks-ht-right")?.textContent).toBe("sources/");
  expect(tip.querySelector(".ks-ht-title")?.textContent).toBe("2025 Q3 过桥贷款尽调纪要");
  expect(tip.querySelector(".ks-ht-meta-text")?.textContent).toBe("sources/2025-q3-bridge-loan.md");
  expect(docBtn.hasAttribute("title")).toBe(false);

  // Moving between child spans inside the same anchor keeps tooltip visible.
  label.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: docBtn }));
  expect(tip.classList.contains("visible")).toBe(true);

  // Moving outside restores native title and hides tooltip.
  docBtn.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  expect(tip.classList.contains("visible")).toBe(false);
  expect(docBtn.getAttribute("title")).toBe("sources/2025-q3-bridge-loan.md");

  // Source citation card displays quote title, node ID, and line-anchored spec path.
  citeBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.getAttribute("data-layout")).toBe("card");
  expect(tip.querySelector(".ks-ht-badge")?.getAttribute("data-tone")).toBe("source");
  expect(tip.querySelector(".ks-ht-right")?.textContent).toBe("#c-202");
  expect(tip.querySelector(".ks-ht-title")?.textContent).toBe("放款纪要");
  expect(tip.querySelector(".ks-ht-meta-text")?.textContent).toBe("sources/loan.md#L10-L24");

  document.dispatchEvent(new Event("scroll", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(false);

  citeBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(false);
});

test("wireHudTooltips shows compact pill tooltip in overflow mode only when overflowing and on keyboard focus", () => {
  const tip = createTooltipHost();
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "ap-ref ref-branch";
  btn.setAttribute("data-ref-branch", "what-if/rate-hike-2026-q4");
  btn.setAttribute("data-ks-tooltip", "what-if/rate-hike-2026-q4");
  btn.setAttribute("data-ks-tooltip-mode", "overflow");
  btn.setAttribute("data-ks-tooltip-mono", "true");
  btn.getBoundingClientRect = () =>
    ({ left: 200, right: 320, top: 150, bottom: 174, width: 120, height: 24 }) as DOMRect;
  const label = document.createElement("span");
  label.className = "ap-ref-text";
  label.textContent = "what-if/rate-hike-2026-q4";
  Object.defineProperty(btn, "scrollWidth", { value: 120, configurable: true });
  Object.defineProperty(btn, "clientWidth", { value: 120, configurable: true });
  Object.defineProperty(label, "scrollWidth", { value: 100, configurable: true });
  Object.defineProperty(label, "clientWidth", { value: 100, configurable: true });
  btn.appendChild(label);
  document.body.appendChild(btn);

  disposeTooltip = wireHudTooltips({ root: document, hideDelayMs: 0 });

  // Not overflowing: stays hidden.
  btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(false);

  // Overflowing inner span: shows compact pill with semantic branch icon.
  Object.defineProperty(label, "scrollWidth", { value: 190, configurable: true });
  btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  expect(tip.getAttribute("data-layout")).toBe("compact");
  expect(tip.querySelector(".ks-ht-compact-icon")?.getAttribute("data-tone")).toBe("branch");
  expect(tip.querySelector(".ks-ht-compact-text")?.textContent).toBe("what-if/rate-hike-2026-q4");
  expect(tip.querySelector(".ks-ht-compact-text")?.getAttribute("data-mono")).toBe("true");

  btn.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  expect(tip.classList.contains("visible")).toBe(false);

  btn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  expect(tip.getAttribute("data-interactive")).toBe("false");
  btn.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
  expect(tip.classList.contains("visible")).toBe(false);
});

test("wireHudTooltips preserves interactive card across grace bridge and mousedown inside tooltip", () => {
  vi.useFakeTimers();
  wb.currentLang = "zh";
  wb.SNAP = {
    active_project_id: "proj-bridge",
    active_branch_id: "main",
    projects: [],
    vault_files: [
      {
        id: "2025-q3-bridge-loan",
        rel_path: "sources/2025-q3-bridge-loan.md",
        title: "2025 Q3 过桥贷款尽调纪要",
        kind: "source",
      },
    ],
    scene: { nodes: [], edges: [] },
  } as any;

  const tip = createTooltipHost();
  const docBtn = document.createElement("button");
  docBtn.type = "button";
  docBtn.className = "ap-ref ref-doc";
  docBtn.setAttribute("data-ref-doc", "sources/2025-q3-bridge-loan.md");
  docBtn.setAttribute("title", "sources/2025-q3-bridge-loan.md");
  docBtn.setAttribute("data-ks-tooltip", "sources/2025-q3-bridge-loan.md");
  docBtn.setAttribute("data-ks-tooltip-mode", "always");
  docBtn.getBoundingClientRect = () =>
    ({ left: 300, right: 440, top: 180, bottom: 204, width: 140, height: 24 }) as DOMRect;
  document.body.appendChild(docBtn);

  disposeTooltip = wireHudTooltips({ root: document, hideDelayMs: 160 });

  docBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);
  expect(tip.getAttribute("data-interactive")).toBe("true");
  const linkBtn = tip.querySelector<HTMLButtonElement>(".ks-ht-meta-row.is-link");
  expect(linkBtn).not.toBeNull();

  // Moving off anchor into gap starts grace period rather than hiding immediately.
  docBtn.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  document.body.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  vi.advanceTimersByTime(100);
  expect(tip.classList.contains("visible")).toBe(true);

  // Entering the interactive tooltip cancels pending hide and keeps it open past delay.
  linkBtn!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  vi.advanceTimersByTime(300);
  expect(tip.classList.contains("visible")).toBe(true);

  // Pressing mouse button on tooltip link must not close before click fires.
  linkBtn!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(true);

  // Leaving tooltip onto background closes once grace delay elapses and restores title.
  linkBtn!.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
  expect(tip.classList.contains("visible")).toBe(true);
  vi.advanceTimersByTime(160);
  expect(tip.classList.contains("visible")).toBe(false);
  expect(tip.getAttribute("data-interactive")).toBe("false");
  expect(docBtn.getAttribute("title")).toBe("sources/2025-q3-bridge-loan.md");
});

test("wireHudTooltips dispatches open_doc, open_source, and trigger_anchor clicks cleanly", () => {
  wb.currentLang = "zh";
  wb.SNAP = {
    active_project_id: "proj-nav",
    active_branch_id: "main",
    projects: [],
    vault_files: [
      { id: "q3-loan", rel_path: "cases/q3-loan.md", title: "Q3 过桥贷款复盘", kind: "case" },
      { id: "loan-memo", rel_path: "sources/loan-memo.md", title: "放款纪要", kind: "source" },
    ],
    scene: {
      nodes: [
        {
          node_id: "#c-202",
          branch_id: "main",
          case_id: "q3-loan",
          kind: "claim",
          class: "claim",
          status: "active",
          content: "现金流周转缺口",
          line_number: 18,
          sources: ['sources/loan-memo.md#L10-L24 "放款纪要"'],
        },
      ],
      edges: [],
    },
  } as any;

  const tip = createTooltipHost();

  const nodeBtn = document.createElement("button");
  nodeBtn.type = "button";
  nodeBtn.className = "ap-ref ref-node";
  nodeBtn.setAttribute("data-ref-node", "c-202");
  nodeBtn.setAttribute("data-ks-tooltip", "#c-202");
  nodeBtn.setAttribute("data-ks-tooltip-mode", "always");
  nodeBtn.getBoundingClientRect = () =>
    ({ left: 260, right: 380, top: 240, bottom: 264, width: 120, height: 24 }) as DOMRect;
  document.body.appendChild(nodeBtn);

  const docBtn = document.createElement("button");
  docBtn.type = "button";
  docBtn.className = "ap-ref ref-doc";
  docBtn.setAttribute("data-ref-doc", "sources/loan-memo.md#L14");
  docBtn.setAttribute("data-ks-tooltip", "sources/loan-memo.md#L14");
  docBtn.setAttribute("data-ks-tooltip-mode", "always");
  docBtn.getBoundingClientRect = () =>
    ({ left: 260, right: 380, top: 280, bottom: 304, width: 120, height: 24 }) as DOMRect;
  document.body.appendChild(docBtn);

  const citeBtn = document.createElement("button");
  citeBtn.type = "button";
  citeBtn.className = "smb-source-chip";
  citeBtn.setAttribute("data-source-raw", 'sources/loan-memo.md#L10-L24 "放款纪要"');
  citeBtn.setAttribute("data-source-node", "c-202");
  citeBtn.setAttribute("data-ks-tooltip", "sources/loan-memo.md#L10-L24");
  citeBtn.setAttribute("data-ks-tooltip-mode", "always");
  citeBtn.getBoundingClientRect = () =>
    ({ left: 260, right: 380, top: 320, bottom: 344, width: 120, height: 24 }) as DOMRect;
  document.body.appendChild(citeBtn);

  const locBtn = document.createElement("button");
  locBtn.type = "button";
  locBtn.className = "ks-nd-location-btn";
  locBtn.setAttribute("data-nd-open-doc", "true");
  locBtn.setAttribute("data-ks-tooltip", "cases/q3-loan.md:L18\n在编辑器定位该节点");
  locBtn.setAttribute("data-ks-tooltip-mode", "always");
  locBtn.textContent = "cases/q3-loan.md:L18";
  locBtn.getBoundingClientRect = () =>
    ({ left: 260, right: 380, top: 360, bottom: 384, width: 120, height: 24 }) as DOMRect;
  let anchorClicks = 0;
  locBtn.addEventListener("click", () => {
    anchorClicks += 1;
  });
  document.body.appendChild(locBtn);

  const recorded: HudTooltipAction[] = [];
  disposeTooltip = wireHudTooltips({
    root: document,
    hideDelayMs: 0,
    onAction: (action) => {
      recorded.push(action);
    },
  });

  // 1. Node card has clickable document row and clickable @source row with trailing arrows.
  nodeBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  const nodeLinks = [...tip.querySelectorAll<HTMLButtonElement>(".ks-ht-meta-row.is-link")];
  expect(nodeLinks).toHaveLength(2);
  expect(nodeLinks.every((btn) => btn.querySelector(".ks-ht-meta-arrow") !== null)).toBe(true);

  nodeLinks[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(tip.classList.contains("visible")).toBe(false);
  expect(recorded).toEqual([
    { kind: "open_doc", relPath: "cases/q3-loan.md", lineNumber: 18, nodeId: "c-202" },
  ]);

  nodeBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  const sourceLinkInNode = tip.querySelectorAll<HTMLButtonElement>(".ks-ht-meta-row.is-link")[1]!;
  sourceLinkInNode.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(recorded[1]).toEqual({
    kind: "open_source",
    rawRef: 'sources/loan-memo.md#L10-L24 "放款纪要"',
    originNodeId: "c-202",
  });

  // 2. Document card emits open_doc with line extraction when #L<line> is present.
  docBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  tip.querySelector<HTMLButtonElement>(".ks-ht-meta-row.is-link")!.dispatchEvent(
    new MouseEvent("click", { bubbles: true }),
  );
  expect(recorded[2]).toEqual({
    kind: "open_doc",
    relPath: "sources/loan-memo.md",
    lineNumber: 14,
  });

  // 3. Source citation card emits open_source with raw spec and originNodeId.
  citeBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  tip.querySelector<HTMLButtonElement>(".ks-ht-meta-row.is-link")!.dispatchEvent(
    new MouseEvent("click", { bubbles: true }),
  );
  expect(recorded[3]).toEqual({
    kind: "open_source",
    rawRef: 'sources/loan-memo.md#L10-L24 "放款纪要"',
    originNodeId: "c-202",
  });

  // 4. Location button row delegates click back to the anchor element directly.
  locBtn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  tip.querySelector<HTMLButtonElement>(".ks-ht-meta-row.is-link")!.dispatchEvent(
    new MouseEvent("click", { bubbles: true }),
  );
  expect(anchorClicks).toBe(1);
  expect(recorded).toHaveLength(4);
  expect(tip.classList.contains("visible")).toBe(false);
});

test("wireHudTooltips reuses structured node card for Risk Audit downstream chips", () => {
  wb.currentLang = "zh";
  wb.SNAP = {
    active_project_id: "proj-risk",
    active_branch_id: "main",
    projects: [],
    vault_files: [{ rel_path: "cases/q3-loan.md", id: "q3-loan", title: "Q3 过桥贷款复盘", kind: "case" }],
    scene: {
      nodes: [
        {
          node_id: "#d-202",
          branch_id: "main",
          case_id: "q3-loan",
          kind: "decision",
          class: "decision",
          status: "stale",
          content: "二期放款须待第三方共管协议签署",
          line_number: 24,
          sources: ['sources/loan-memo.md#L12-L19 "放款纪要"'],
        },
      ],
      edges: [],
    },
  } as any;

  const tip = createTooltipHost();
  const chip = document.createElement("button");
  chip.type = "button";
  chip.className = "ks-plugin-downstream-chip";
  chip.setAttribute("data-audit-downstream-jump", "d-202");
  chip.setAttribute("data-ref-node", "d-202");
  chip.setAttribute("data-status", "stale");
  chip.setAttribute("data-ks-tooltip", "#d-202 — 二期放款须待第三方共管协议签署");
  chip.setAttribute("data-ks-tooltip-mode", "always");
  chip.innerHTML = `<span class="ks-plugin-status-dot" data-slot="badge-dot" data-tone="stale"></span><span>#d-202</span>`;
  chip.getBoundingClientRect = () =>
    ({ left: 320, right: 410, top: 260, bottom: 282, width: 90, height: 22 }) as DOMRect;
  document.body.appendChild(chip);

  const recorded: HudTooltipAction[] = [];
  disposeTooltip = wireHudTooltips({
    root: document,
    hideDelayMs: 0,
    onAction: (action) => {
      recorded.push(action);
    },
  });

  const labelSpan = chip.querySelector("span:last-child")!;
  labelSpan.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

  expect(tip.classList.contains("visible")).toBe(true);
  expect(tip.getAttribute("data-layout")).toBe("card");
  expect(tip.getAttribute("data-interactive")).toBe("true");
  expect(tip.querySelector(".ks-ht-badge")?.getAttribute("data-tone")).toBe("stale");
  expect(tip.querySelector(".ks-ht-status")?.textContent).toBe("待复核");
  expect(tip.querySelector(".ks-ht-right")?.textContent).toBe("#d-202");
  expect(tip.querySelector(".ks-ht-body")?.textContent).toBe("二期放款须待第三方共管协议签署");

  const metaLinks = [...tip.querySelectorAll<HTMLButtonElement>(".ks-ht-meta-row.is-link")];
  expect(metaLinks).toHaveLength(2);
  metaLinks[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(recorded).toEqual([
    { kind: "open_doc", relPath: "cases/q3-loan.md", lineNumber: 24, nodeId: "d-202" },
  ]);
});
