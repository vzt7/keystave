// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dialogStore } from "../core/dialogStore.ts";
import { hooks } from "../core/hooks.ts";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { WorkspaceOverlaysIsland } from "./WorkspaceOverlaysIsland.tsx";

function makeSnapshot(overrides: Partial<RuntimeSnapshot> = {}): RuntimeSnapshot {
  return {
    active_project_id: "proj-1",
    has_active_project: true,
    active_project_root: "/tmp/proj-1",
    active_file_path: "cases/demo.md",
    active_file_content: "",
    active_branch: "main",
    scrubber_timestamp: null,
    active_mode: "decision_os",
    active_theme_id: "cosmos",
    projects: [
      {
        project_id: "proj-1",
        name: "Alpha Project",
        root_path: "/tmp/proj-1",
        mode: "decision_os",
        case_count: 2,
        path_missing: false,
      },
    ],
    vault_files: [],
    scene: {
      nodes: [],
      edges: [],
      entity_ribbons: [],
    },
    overview: {
      active_nodes: 0,
      stale_nodes: 0,
      falsified_nodes: 0,
      recent_mutations: [],
    },
    system_tray: {
      tray_icon_visible: true,
      runtime_mode: "workbench",
      window_visible: true,
      desktop_shell_released: false,
      close_to_tray_enabled: true,
      mcp_project_scope: "all",
      tray_icon_status_mode: "none",
      tray_menu_show_status: false,
      gpu_rendering_suspended: false,
      builtin_mcp_active: true,
      builtin_mcp_stdio_cmd: "keystave mcp --vault /tmp/proj-1",
      builtin_mcp_http_endpoint: "http://127.0.0.1:4319/api/mcp",
      mcp_call_count: 0,
      last_mcp_tool: "keystave_recall",
      last_mcp_agent: "mcp-cc",
    },
    ...overrides,
  } as unknown as RuntimeSnapshot;
}

describe("WorkspaceOverlaysIsland", () => {
  const prevOpenOnboarding = hooks.openFirstRunOnboarding;
  const prevCloseHostPopups = hooks.closeHostPopups;

  beforeEach(() => {
    cleanup();
    wb.currentLang = "zh";
    hudStore.getState().setLang("zh");
    dialogStore.getState().closeAll();
    hooks.closeHostPopups = () => {};
    document.body.innerHTML = `
      <section class="ks-empty-workspace-overlay" id="ks-empty-workspace-overlay" data-open="false" data-react-island="empty-workspace-overlay" hidden></section>
    `;
  });

  afterEach(() => {
    cleanup();
    hooks.openFirstRunOnboarding = prevOpenOnboarding;
    hooks.closeHostPopups = prevCloseHostPopups;
  });

  it("shows empty workspace overlay with missing projects and wires create, relocate, and onboarding triggers", () => {
    const onboardingSpy = vi.fn();
    hooks.openFirstRunOnboarding = onboardingSpy;

    const snap = makeSnapshot({
      has_active_project: false,
      active_project_id: "",
      projects: [
        {
          project_id: "proj-missing",
          name: "Moved Vault",
          root_path: "/old/moved-vault",
          mode: "decision_os",
          case_count: 3,
          path_missing: true,
        },
      ] as RuntimeSnapshot["projects"],
    });
    wb.SNAP = snap;
    hudStore.getState().setSnapshot(snap);

    render(<WorkspaceOverlaysIsland />);

    const overlay = document.getElementById("ks-empty-workspace-overlay")!;
    expect(overlay.hidden).toBe(false);
    expect(overlay.getAttribute("data-open")).toBe("true");

    const missingWrap = document.getElementById("empty-workspace-missing-wrap")!;
    expect(missingWrap.hidden).toBe(false);
    expect(document.querySelector(".ks-empty-missing-name")?.textContent).toBe("Moved Vault");
    expect(document.querySelector(".ks-empty-missing-path")?.textContent).toBe("/old/moved-vault");

    fireEvent.click(document.querySelector('[data-relocate-proj="proj-missing"]')!);
    expect(dialogStore.getState().relocateProject.open).toBe(true);
    expect(dialogStore.getState().relocateProject.projectId).toBe("proj-missing");

    fireEvent.click(document.getElementById("empty-workspace-open-btn")!);
    expect(dialogStore.getState().createProject.open).toBe(true);

    fireEvent.click(document.getElementById("empty-workspace-agent-setup-btn")!);
    expect(onboardingSpy).toHaveBeenCalledWith({ resetToFirstStep: true, source: "manual" });

    // Once an active project is present, the overlay hides cleanly
    const activeSnap = makeSnapshot({ has_active_project: true });
    wb.SNAP = activeSnap;
    act(() => {
      hudStore.getState().setSnapshot(activeSnap);
    });
    expect(overlay.hidden).toBe(true);
    expect(overlay.getAttribute("data-open")).toBe("false");
  });

  it("updates overlay copy reactively when HUD language switches", () => {
    const snap = makeSnapshot({ has_active_project: false });
    wb.SNAP = snap;
    hudStore.getState().setSnapshot(snap);

    render(<WorkspaceOverlaysIsland />);
    const zhTitle = document.querySelector(".ks-empty-workspace-title")?.textContent ?? "";

    act(() => {
      wb.currentLang = "en";
      hudStore.getState().setLang("en");
    });
    const enTitle = document.querySelector(".ks-empty-workspace-title")?.textContent ?? "";
    expect(enTitle).not.toBe(zhTitle);
    expect(enTitle.length).toBeGreaterThan(0);
  });
});
