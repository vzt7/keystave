import { EditorState } from "@codemirror/state";
import { afterEach, expect, test } from "vitest";
import { wb } from "../core/state.ts";
import { resolveActiveSourceExtractionSelection } from "./sourceCitations.ts";

afterEach(() => {
  wb.SNAP = null;
  wb.editorView = null;
  wb.currentFrontmatterLineCount = 0;
});

test("source extraction preserves a repeated passage, whitespace and inclusive file lines", () => {
  const sourcePath = "sources/notes.md";
  wb.SNAP = { active_file_path: sourcePath } as typeof wb.SNAP;
  wb.currentFrontmatterLineCount = 3;
  const doc = "repeated  words\n\n  repeated  words\n\tsecond line  \nnext";
  function select(to: number) {
    const state = EditorState.create({ doc, selection: { anchor: to, head: doc.indexOf("\n") } });
    wb.editorView = { state } as typeof wb.editorView;
    return resolveActiveSourceExtractionSelection();
  }
  expect(select(doc.indexOf("\t"))).toEqual({ sourcePath, rawExcerpt: "repeated  words", lineRange: "L6" });
  expect(select(doc.indexOf("next"))).toEqual({
    sourcePath, rawExcerpt: "repeated  words\n\tsecond line", lineRange: "L6-L7",
  });
});
