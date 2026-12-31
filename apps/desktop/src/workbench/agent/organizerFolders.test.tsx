import { expect, test } from "vitest";
import type { RuntimeSnapshot } from "../core/types.ts";
import { destinationOf, folderIndex, includes, selectTree, selectionOf } from "./organizerFolders.ts";

test("legacy grants keep their existing scope and save location", () => {
  expect(destinationOf({ folder: "" })).toBe("Inbox");
  expect(selectionOf({ folder: "" }).entire).toBe(true);
  expect(destinationOf({ folder: "Work/Week" })).toBe("Work/Week");
  const saved = { folder: "Archive", capture: "Inbox", rules: { "Archive": true, "Archive/X": false } };
  expect(destinationOf(saved)).toBe("Inbox");
  expect(includes(selectionOf(saved).rules, "Inbox")).toBe(false);
});

test("folder counts use path components, nested overrides, and only eligible file extensions", () => {
  const snapshot = {
    source_dirs: ["Empty", "A", "A/B/C", "A2/B"],
    vault_files: ["sources/root.md", "sources/A/1.md", "sources/A/B/2.MD",
      "sources/A/B/C/3.md", "sources/A2/B/4.md", "sources/A/5.txt", "cases/z.md",
      "sources/A/B/6.TXT", "sources/A/B/C/7.MARKDOWN", "sources/root.markdown", "cases/8.txt"].map(rel_path => ({ rel_path })),
  } as RuntimeSnapshot;
  const prior = selectionOf({folder: "A/B"});
  const rules = selectTree(selectTree(selectTree(new Map(), "A", true), "A/B", false), "A/B/C", true);
  const index = folderIndex(snapshot, "Inbox", { entire: false, rules }, prior);
  expect(index.root).toMatchObject({total:5, selected:2});
  expect(index.manualOnly).toBe(2);
  expect(index.added).toBe(1);
  expect(index.folders.get("A")).toMatchObject({total:3, selected:2, mixed:true});
  expect(index.folders.get("A/B")).toMatchObject({total:2, selected:1, mixed:true});
  expect(index.folders.get("A2/B")?.checked).toBe(false);
  expect(index.folders.get("Inbox")?.exists).toBe(false);
  expect(index.folders.get("Empty")?.exists).toBe(true);
  expect(selectTree(rules, "A", false).size).toBe(0);
  expect(selectTree(rules, "A", true)).toEqual(new Map([["A",true]]));
  const project = folderIndex(snapshot, "Inbox", {entire:true, rules}, prior);
  expect(project.root.selected).toBe(5);
  expect(project.manualOnly).toBe(4);
});
