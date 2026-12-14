import { cleanup, fireEvent, render } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, expect, test } from "vitest";
import { useMenuHoverPill } from "#hooks/useMenuHoverPill";
import { useSlidingTabIndicator } from "#hooks/useSlidingTabIndicator";
import { attachSlidingMenuHoverPill } from "#lib/menuHoverPill";
import { attachSlidingTabIndicator, syncSlidingTabIndicator } from "#lib/slidingIndicator";

afterEach(() => {
  cleanup();
});

function stubBox(
  el: HTMLElement,
  box: { left?: number; top?: number; width?: number; height?: number; clientHeight?: number },
) {
  if (box.left !== undefined) {
    Object.defineProperty(el, "offsetLeft", { value: box.left, configurable: true });
  }
  if (box.top !== undefined) {
    Object.defineProperty(el, "offsetTop", { value: box.top, configurable: true });
  }
  if (box.width !== undefined) {
    Object.defineProperty(el, "offsetWidth", { value: box.width, configurable: true });
  }
  if (box.height !== undefined) {
    Object.defineProperty(el, "offsetHeight", { value: box.height, configurable: true });
  }
  if (box.clientHeight !== undefined) {
    Object.defineProperty(el, "clientHeight", { value: box.clientHeight, configurable: true });
  }
}

test("attachSlidingTabIndicator snaps initially, glides across 2D wrapped tabs, and resets when hidden", () => {
  const container = document.createElement("div");
  const slider = document.createElement("span");
  slider.setAttribute("data-slot", "tab-slider");
  const tabA = document.createElement("button");
  tabA.setAttribute("role", "tab");
  tabA.setAttribute("aria-selected", "true");
  tabA.dataset.tone = "all";
  const tabB = document.createElement("button");
  tabB.setAttribute("role", "tab");
  tabB.setAttribute("aria-selected", "false");
  tabB.dataset.tone = "stale";
  container.append(slider, tabA, tabB);
  document.body.append(container);

  stubBox(tabA, { left: 4, top: 4, width: 64, height: 26 });
  stubBox(tabB, { left: 12, top: 36, width: 92, height: 26 });

  const handle = attachSlidingTabIndicator(container, {
    axis: "both",
    onSync: (activeEl, sl) => {
      sl.dataset.tone = activeEl?.dataset.tone ?? "all";
    },
  });

  expect(container.dataset.sliderReady).toBe("true");
  expect(slider.dataset.positioned).toBe("true");
  expect(slider.style.transform).toBe("translate3d(4px, 4px, 0)");
  expect(slider.style.width).toBe("64px");
  expect(slider.style.height).toBe("26px");
  expect(slider.dataset.tone).toBe("all");

  // Switch active tab to wrapped second row -> glides to (12, 36) and updates tone
  tabA.setAttribute("aria-selected", "false");
  tabB.setAttribute("aria-selected", "true");
  handle.sync();
  expect(slider.style.transform).toBe("translate3d(12px, 36px, 0)");
  expect(slider.style.width).toBe("92px");
  expect(slider.dataset.tone).toBe("stale");

  // Collapse container (`offsetWidth = 0`) -> clears positioned/ready so next reveal snaps cleanly
  stubBox(tabB, { width: 0, height: 0 });
  syncSlidingTabIndicator(container, { axis: "both" });
  expect(container.dataset.sliderReady).toBeUndefined();
  expect(slider.dataset.positioned).toBeUndefined();

  handle.disconnect();
  container.remove();
});

test("attachSlidingMenuHoverPill glides across dividers, morphs danger tone, and clamps inside nested scroll viewports", () => {
  const menu = document.createElement("div");
  const header = document.createElement("div");
  header.className = "menu-head";
  const scrollList = document.createElement("div");
  scrollList.className = "menu-scroll";
  const optA = document.createElement("button");
  optA.className = "menu-item active";
  const optB = document.createElement("button");
  optB.className = "menu-item is-danger";
  const divider = document.createElement("div");
  divider.className = "menu-divider";
  const footerBtn = document.createElement("button");
  footerBtn.className = "menu-item";

  scrollList.append(optA, optB);
  menu.append(header, scrollList, divider, footerBtn);
  document.body.append(menu);

  stubBox(scrollList, { left: 0, top: 24, width: 200, height: 60, clientHeight: 60 });
  stubBox(optA, { left: 4, top: 0, width: 192, height: 30 });
  stubBox(optB, { left: 4, top: 45, width: 192, height: 30 });
  stubBox(footerBtn, { left: 4, top: 92, width: 192, height: 30 });

  const handle = attachSlidingMenuHoverPill(menu, {
    itemSelector: ".menu-item",
    scrollViewport: ".menu-scroll",
    hideOnSelector: ".menu-head",
    syncHorizontal: true,
  });

  const pill = menu.querySelector<HTMLElement>(':scope > [data-slot="menu-hover-pill"]')!;
  expect(pill).not.toBeNull();
  expect(menu.getAttribute("data-has-hover-pill")).toBe("true");
  expect(pill.style.opacity).toBe("0");

  // 1) Hover first item -> reveals at y=24, h=30, no danger tone
  fireEvent.pointerOver(optA);
  expect(pill.style.opacity).toBe("1");
  expect(pill.style.transform).toBe("translate3d(0, 24px, 0)");
  expect(pill.style.height).toBe("30px");
  expect(pill.dataset.tone).toBeUndefined();

  // 2) Hover partially clipped danger item -> clamps height to viewportBottom (84 - 69 = 15px) and applies danger tone
  fireEvent.pointerOver(optB);
  expect(pill.style.opacity).toBe("1");
  expect(pill.style.transform).toBe("translate3d(0, 69px, 0)");
  expect(pill.style.height).toBe("15px");
  expect(pill.dataset.tone).toBe("danger");

  // 3) Crossing divider preserves visibility without blink; entering footer glides continuously and clears danger tone
  fireEvent.pointerOver(divider);
  expect(pill.style.opacity).toBe("1");
  fireEvent.pointerOver(footerBtn);
  expect(pill.style.opacity).toBe("1");
  expect(pill.style.transform).toBe("translate3d(0, 92px, 0)");
  expect(pill.style.height).toBe("30px");
  expect(pill.dataset.tone).toBeUndefined();

  // 4) Hovering section header hides pill cleanly
  fireEvent.pointerOver(header);
  expect(pill.style.opacity).toBe("0");

  handle.disconnect();
  menu.remove();
});

test("useSlidingTabIndicator and useMenuHoverPill wire declarative React controls", () => {
  function Demo() {
    const [tab, setTab] = useState<"a" | "b">("a");
    const tabsRef = useRef<HTMLDivElement | null>(null);
    const menuRef = useRef<HTMLDivElement | null>(null);
    useSlidingTabIndicator(tabsRef, { axis: "x" }, [tab]);
    useMenuHoverPill(menuRef, { itemSelector: ".demo-item" }, []);

    return (
      <div>
        <div ref={tabsRef} role="tablist">
          <span className="ks-tab-slider" data-slot="tab-slider" aria-hidden="true" />
          <button type="button" role="tab" aria-selected={tab === "a"} onClick={() => setTab("a")}>
            A
          </button>
          <button type="button" role="tab" aria-selected={tab === "b"} onClick={() => setTab("b")}>
            B
          </button>
        </div>
        <div ref={menuRef} role="menu" data-has-hover-pill="true">
          <div className="ks-menu-hover-pill" data-slot="menu-hover-pill" aria-hidden="true" />
          <button type="button" className="demo-item" role="menuitem">
            One
          </button>
          <button type="button" className="demo-item is-danger" role="menuitem">
            Delete
          </button>
        </div>
      </div>
    );
  }

  const { container } = render(<Demo />);
  const menu = container.querySelector<HTMLElement>('[role="menu"]')!;
  const pill = menu.querySelector<HTMLElement>('[data-slot="menu-hover-pill"]')!;
  const deleteBtn = menu.querySelector<HTMLElement>(".is-danger")!;
  stubBox(deleteBtn, { left: 4, top: 34, width: 140, height: 28 });

  fireEvent.pointerOver(deleteBtn);
  expect(pill.style.opacity).toBe("1");
  expect(pill.dataset.tone).toBe("danger");
  fireEvent.mouseLeave(menu);
  expect(pill.style.opacity).toBe("0");
});
