import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { isModalOpen } from "../core/modals.ts";
import { closeAllPluginModals, openPluginModal } from "../core/pluginModalStore.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { PluginModalHost } from "./PluginModalHost.tsx";

let portal: HTMLElement;
let rootEl: HTMLElement;

beforeEach(() => {
  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);

  rootEl = document.createElement("div");
  rootEl.id = HUD_ROOT_ID;
  rootEl.hidden = true;
  document.body.append(rootEl);
});

afterEach(() => {
  closeAllPluginModals();
  cleanup();
  document.body.replaceChildren();
});

test("PluginModalHost renders Base UI Dialog inside #ks-react-portal, sanitizes XSS, supports async confirm & Escape isolation", async () => {
  const root = renderRootSync(rootEl, <PluginModalHost />);
  try {
    expect(isModalOpen()).toBe(false);

    let resolveStep = false;
    await act(async () => {
      openPluginModal({
        id: "test-baseui-plugin-modal",
        pluginId: "ext.modal-test",
        title: "Plugin <script>alert(1)</script> Title",
        subtitle: "Subtitle check",
        bodyHtml:
          '<p id="safe-p">Hello</p><svg onload="evil()"></svg><iframe srcdoc="<p>bad</p>"></iframe><a href="javascript:evil()">link</a>',
        confirmText: "Apply",
        cancelText: "Close",
        onConfirm: async (modalEl) => {
          expect(modalEl.querySelector("#safe-p")?.textContent).toBe("Hello");
          if (!resolveStep) {
            resolveStep = true;
            return false;
          }
          return true;
        },
      });
    });

    const popup = await screen.findByRole("dialog");
    expect(portal.contains(popup)).toBe(true);
    expect(popup.id).toBe("test-baseui-plugin-modal");
    expect(popup.dataset.pluginModal).toBe("true");
    expect(popup.dataset.pluginId).toBe("ext.modal-test");
    expect(isModalOpen()).toBe(true);

    // Dangerous tags and inline handlers must not survive into the live DOM
    expect(popup.querySelector("iframe")).toBeNull();
    expect(popup.querySelector("script")).toBeNull();
    expect(popup.querySelector("svg[onload]")).toBeNull();
    expect(popup.querySelector("a")?.getAttribute("href")).toBe("#");

    const confirmBtn = popup.querySelector<HTMLButtonElement>("[data-plugin-modal-confirm]");
    expect(confirmBtn).not.toBeNull();

    // First click returns `false` -> keeps dialog open
    await act(async () => {
      fireEvent.click(confirmBtn!);
    });
    expect(screen.queryByRole("dialog")).not.toBeNull();

    // Second click returns `true` -> closes dialog
    await act(async () => {
      fireEvent.click(confirmBtn!);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(isModalOpen()).toBe(false);

    // Pressing Escape closes Base UI dialog without leaking to window listeners
    const windowEscapes: KeyboardEvent[] = [];
    const onWindowKeydown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") windowEscapes.push(ev);
    };
    window.addEventListener("keydown", onWindowKeydown);
    await act(async () => {
      openPluginModal({
        id: "esc-plugin-modal",
        pluginId: "ext.modal-test",
        title: "Esc check",
        bodyHtml: "<p>Press esc</p>",
      });
    });
    const escPopup = await screen.findByRole("dialog");
    let notCanceled = true;
    await act(async () => {
      notCanceled = fireEvent.keyDown(escPopup, { key: "Escape" });
    });
    window.removeEventListener("keydown", onWindowKeydown);
    expect(notCanceled).toBe(false);
    expect(windowEscapes).toHaveLength(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    root.unmount();
  }
});
