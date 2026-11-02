import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { Dialog, DialogContent, DialogTitle } from "./dialog.tsx";

let portal: HTMLElement;

beforeEach(() => {
  portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);
});

afterEach(() => {
  cleanup();
  portal.remove();
});

test("dialog popups portal into #ks-react-portal and close with the icons.ts glyph", async () => {
  render(
    <Dialog open>
      <DialogContent>
        <DialogTitle>Export</DialogTitle>
      </DialogContent>
    </Dialog>,
  );
  const popup = await screen.findByRole("dialog");
  expect(portal.contains(popup)).toBe(true);
  expect(popup.querySelector('[data-slot="dialog-close"] [data-slot="icon"] svg')).not.toBeNull();
});

test("Escape closes the dialog without reaching window listeners (§4.4)", async () => {
  const windowEscapes: KeyboardEvent[] = [];
  const onWindowKeydown = (ev: KeyboardEvent) => {
    if (ev.key === "Escape") windowEscapes.push(ev);
  };
  window.addEventListener("keydown", onWindowKeydown);

  render(
    <Dialog defaultOpen>
      <DialogContent>
        <DialogTitle>Export</DialogTitle>
      </DialogContent>
    </Dialog>,
  );
  const popup = await screen.findByRole("dialog");

  let notCanceled = true;
  await act(async () => {
    notCanceled = fireEvent.keyDown(popup, { key: "Escape" });
  });
  window.removeEventListener("keydown", onWindowKeydown);

  expect(notCanceled).toBe(false);
  expect(windowEscapes).toHaveLength(0);
  expect(popup.getAttribute("data-closed") !== null || !popup.isConnected).toBe(true);
});
