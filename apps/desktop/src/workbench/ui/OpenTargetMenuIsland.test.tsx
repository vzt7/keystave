// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HUD_PORTAL_ID } from "#lib/portal";
import { hudStore } from "../core/hudStore.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { OPEN_TARGET_STORAGE_KEY } from "../project/openTargetsModel.ts";
import {
  closeOpenTargetMenu,
  openOpenTargetMenu,
} from "../project/projectExport.ts";
import { OpenTargetMenuIsland } from "./OpenTargetMenuIsland.tsx";

describe("OpenTargetMenuIsland", () => {
  let invokedCommands: Array<{ cmd: string; payload: Record<string, unknown> }> = [];
  let prevPluginHost: typeof wb.pluginHost;

  beforeEach(() => {
    cleanup();
    invokedCommands = [];
    prevPluginHost = wb.pluginHost;
    wb.pluginHost = null;
    wb.currentLang = "zh";
    const mockTargets = [
      { id: "finder" as const, label: "Finder", category: "file_manager" as const },
      { id: "obsidian" as const, label: "Obsidian", category: "notes" as const },
      { id: "terminal" as const, label: "Terminal", category: "terminal" as const },
    ];
    wb.openTargets = mockTargets;
    wb.openTargetsMenuOpen = false;
    wb.SNAP = {
      active_project_id: "proj-1",
      has_active_project: true,
      active_project_root: "/tmp/keystave-demo",
      projects: [
        {
          project_id: "proj-1",
          name: "Demo",
          root_path: "/tmp/keystave-demo",
          mode: "decision_os",
          case_count: 1,
        },
      ],
    } as unknown as RuntimeSnapshot;
    hudStore.getState().setLang("zh");
    hudStore.getState().setSnapshot(wb.SNAP);
    window.localStorage.removeItem(OPEN_TARGET_STORAGE_KEY);

    (window as unknown as Record<string, unknown>).__TAURI__ = {
      core: {
        invoke: vi.fn(
          async (
            tauriCmd: string,
            args?: Record<string, unknown>,
          ) => {
            invokedCommands.push({ cmd: tauriCmd, payload: args ?? {} });
            if (tauriCmd === "list_open_targets") {
              return mockTargets;
            }
            if (tauriCmd === "open_project_with_target") {
              return { target_id: args?.targetId ?? "finder" };
            }
            return null;
          },
        ),
      },
    };

    document.body.innerHTML = `
      <div class="ks-open-target-split" id="top-open-target-split">
        <button type="button" id="top-reveal-project-btn">
          <span class="ks-reveal-app-icon"></span>
          <span class="ks-open-target-label"></span>
        </button>
        <button type="button" id="top-open-target-menu-btn" aria-expanded="false"></button>
      </div>
      <div id="${HUD_PORTAL_ID}"></div>
    `;
  });

  afterEach(() => {
    closeOpenTargetMenu();
    cleanup();
    wb.pluginHost = prevPluginHost;
    delete (window as unknown as Record<string, unknown>).__TAURI__;
  });

  it("portals grouped open targets, plugin exporters, and copy-path into #ks-react-portal and launches on click", async () => {
    const exporterRun = vi.fn(async () => ({
      artifact: {
        filename: "summary.md",
        mimeType: "text/markdown",
        content: "# Summary",
      },
    }));
    wb.pluginHost = {
      listVaultExporters: () => [{ id: "exp-md", label: "Export Markdown Summary" }],
      runVaultExporter: exporterRun,
    } as unknown as typeof wb.pluginHost;

    render(<OpenTargetMenuIsland />);
    expect(document.getElementById("ks-open-target-portal")).toBeNull();

    await act(async () => {
      openOpenTargetMenu();
    });

    const portal = document.getElementById("ks-open-target-portal");
    expect(portal).not.toBeNull();
    expect(portal?.parentElement?.id).toBe(HUD_PORTAL_ID);
    expect(portal?.getAttribute("role")).toBe("menu");
    expect(portal?.querySelectorAll('[role="menuitemradio"]').length).toBe(3);
    expect(portal?.querySelector('[data-open-target-id="finder"]')?.getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(portal?.querySelector('[data-plugin-exporter-id="exp-md"]')?.textContent).toContain(
      "Export Markdown Summary",
    );

    // Click Obsidian -> launches target, persists preference, closes menu
    await act(async () => {
      fireEvent.click(portal!.querySelector('[data-open-target-id="obsidian"]')!);
    });
    expect(
      invokedCommands.some(
        (c) => c.cmd === "open_project_with_target" && c.payload.targetId === "obsidian",
      ),
    ).toBe(true);
    expect(window.localStorage.getItem(OPEN_TARGET_STORAGE_KEY)).toBe("obsidian");
    expect(document.getElementById("ks-open-target-portal")).toBeNull();

    // Reopen -> Obsidian is now checked, and clicking plugin exporter invokes pluginHost
    await act(async () => {
      openOpenTargetMenu();
    });
    const reopened = document.getElementById("ks-open-target-portal")!;
    expect(
      reopened.querySelector('[data-open-target-id="obsidian"]')?.getAttribute("aria-checked"),
    ).toBe("true");
    await act(async () => {
      fireEvent.click(reopened.querySelector('[data-plugin-exporter-id="exp-md"]')!);
    });
    expect(exporterRun).toHaveBeenCalledWith("exp-md");
    expect(document.getElementById("ks-open-target-portal")).toBeNull();
  });
});
