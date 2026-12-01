import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import {
  closeAllKsModals,
  isModalOpen,
  openActionConfirmModal,
} from "../core/modals.ts";
import { wb } from "../core/state.ts";
import { HUD_ROOT_ID, renderRootSync } from "../hudRoot.tsx";
import { ActionConfirmDialog } from "./ActionConfirmDialog.tsx";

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
  closeAllKsModals();
  cleanup();
  portal.remove();
  rootEl.remove();
});

test("ActionConfirmDialog renders inside #ks-react-portal, honors tones, and runs confirm callback", async () => {
  const root = renderRootSync(rootEl, <ActionConfirmDialog />);
  const onConfirm = vi.fn(async () => {});

  try {
    expect(isModalOpen()).toBe(false);

    act(() => {
      openActionConfirmModal({
        actionKey: "invalidate::n-1",
        tone: "danger",
        title: "标记节点为已证伪",
        description: "上游证伪将令下游依赖节点转为待复核状态。",
        targetBadge: "#n-1",
        targetDetail: "旧版定价方案已作废",
        confirmLabel: "确认证伪",
        cancelLabel: "取消",
        onConfirm,
      });
    });

    const dialogEl = portal.querySelector<HTMLElement>("#ks-action-confirm-modal");
    expect(dialogEl).not.toBeNull();
    expect(dialogEl?.dataset.actionConfirmDialog).toBe("true");
    expect(dialogEl?.dataset.confirmTone).toBe("danger");
    expect(dialogEl?.dataset.confirmActionKey).toBe("invalidate::n-1");
    expect(screen.getByText("#n-1")).not.toBeNull();
    expect(screen.getByText("旧版定价方案已作废")).not.toBeNull();
    expect(isModalOpen()).toBe(true);

    // Cancel dismisses without invoking onConfirm
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(portal.querySelector("#ks-action-confirm-modal")).toBeNull();
    });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(isModalOpen()).toBe(false);
    expect(wb.actionConfirmModalState.isOpen).toBe(false);

    // Reopen with valid tone and confirm executes callback and closes
    act(() => {
      openActionConfirmModal({
        actionKey: "revalidate::n-1",
        tone: "valid",
        title: "恢复为有效",
        description: "确认恢复该节点",
        confirmLabel: "确认恢复",
        onConfirm,
      });
    });

    expect(portal.querySelector("#action-confirm-modal-target")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "确认恢复" }));
    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(portal.querySelector("#ks-action-confirm-modal")).toBeNull();
    });
    expect(isModalOpen()).toBe(false);

    // closeAllKsModals dismisses an open ActionConfirmDialog cleanly
    act(() => {
      openActionConfirmModal({
        actionKey: "dismiss-all",
        tone: "warning",
        title: "确认操作",
        description: "测试统一关闭",
        onConfirm,
      });
    });
    expect(isModalOpen()).toBe(true);

    act(() => {
      expect(closeAllKsModals()).toBe(true);
    });
    await waitFor(() => {
      expect(portal.querySelector("#ks-action-confirm-modal")).toBeNull();
    });
    expect(wb.actionConfirmModalState.isOpen).toBe(false);
  } finally {
    root.unmount();
  }
});
