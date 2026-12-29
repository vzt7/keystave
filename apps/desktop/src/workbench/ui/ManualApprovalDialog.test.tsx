import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { extractionApproval } from "../agent/organizer.ts";
import { t } from "../core/i18n.ts";
import { ManualApprovalDialog } from "./ManualApprovalDialog.tsx";

afterEach(() => {
  cleanup();
  extractionApproval.setState({ current: null });
  document.getElementById(HUD_PORTAL_ID)?.remove();
});

test.each([true, false])("manual approval shows the exact source and proposed points before deciding (%s)", allow => {
  const portal = document.createElement("div");
  portal.id = HUD_PORTAL_ID;
  document.body.append(portal);
  const decide = vi.fn();
  const content = "<strong>Friday</strong>";
  extractionApproval.setState({ current: {
    path: "sources/a.txt", decide, proposal: {
      nodes: [
        { key: "n1", topic: "Timetable", content, edges: [{ relation: "supports", target: "n2" }] },
        { key: "n2", topic: "Timetable", content: "Check the calendar" },
      ],
      corrections: [{ from: "n1", target: "n2", decision: "withdraw", summary: "No connection" }],
      review: "Check the day",
    },
  } });
  render(<ManualApprovalDialog />);
  const dialog = portal.querySelector("#manual-extraction-approval")!;
  expect(screen.getAllByText("Timetable")).toHaveLength(1);
  expect(dialog.textContent).toContain(t("organizer.causeWithdraw") + " #2 → #1");
  expect(dialog.textContent).toContain("No connection");
  for (const text of ["sources/a.txt", content, "Check the day", t("organizer.reviewEvidence") + " #2"]) {
    expect(dialog.textContent).toContain(text);
  }
  expect(decide).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: t(allow ? "agent.confirmAllow" : "organizer.skip") }));
  expect(decide).toHaveBeenCalledExactlyOnceWith(allow);
});
