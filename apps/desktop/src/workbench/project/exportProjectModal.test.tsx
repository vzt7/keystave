// The export preview lists vault paths as text: a file name on disk is not markup.
import { expect, test } from "vitest";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { wireExportProjectModal } from "./exportProjectModal.ts";

test("export preview shows vault file names as text, never as HTML", () => {
  // macOS and Linux allow `<`, `>` and quotes in file names; an external agent or Finder can create one.
  const hostilePath = `sources/<img src=x data-injected="1">"&.md`;
  document.body.innerHTML = `
    <button type="button" id="top-export-project-btn"></button>
    <div class="ks-modal-backdrop" id="export-project-modal">
      <div id="export-project-summary"></div>
      <div id="export-file-list-preview"></div>
    </div>`;
  wb.SNAP = {
    active_project_id: "p",
    active_file_path: "cases/a.md",
    active_file_content: "",
    projects: [],
    vault_files: [{ id: "s", title: "Hostile", kind: "source", rel_path: hostilePath }],
  } as unknown as RuntimeSnapshot;

  wireExportProjectModal();
  document.getElementById("top-export-project-btn")?.click();

  const preview = document.getElementById("export-file-list-preview");
  expect(preview?.querySelector("img, [data-injected]")).toBeNull();
  const paths = [...(preview?.querySelectorAll(".ks-export-file-row > span:first-child") ?? [])].map(
    (el) => el.textContent,
  );
  expect(paths).toContain(hostilePath);
});
