import type { RuntimeSnapshot } from "../core/types.ts";

export type Rules = ReadonlyMap<string, boolean>;
export type Selection = { entire: boolean; rules: Rules };
export type FolderState = { folder: string; capture?: string; rules?: Record<string, boolean> };

export const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const leaf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const under = (path: string, dir: string) => path === dir || path.startsWith(dir + "/");
export const destinationOf = (s: FolderState) => s.capture || s.folder || "Inbox";
export function selectionOf(s: FolderState): Selection {
  const entries = Object.entries(s.rules ?? {});
  return { entire: !entries.length && s.folder === "",
    rules: entries.length ? new Map(entries) : new Map([[s.folder || destinationOf(s), true]]) };
}
export function includes(rules: Rules, path: string) {
  for (let dir = path; dir; dir = parent(dir)) if (rules.has(dir)) return rules.get(dir)!;
  return false;
}
export function selectTree(rules: Rules, path: string, checked: boolean) {
  const next = new Map([...rules].filter(([key]) => !under(key, path)));
  if (includes(next, parent(path)) !== checked) next.set(path, checked);
  return next;
}
export function equalSelection(a: Selection, b: Selection) {
  return a.entire === b.entire && (a.entire || (a.rules.size === b.rules.size &&
    [...a.rules].every(([path, flag]) => b.rules.get(path) === flag)));
}

export function invalidFolder(path: string) {
  return !path || /[:#"\\<>|?*\p{Cc}]/u.test(path) || path.split("/").some(part =>
    !part || part !== part.trim() || part.startsWith(".") || part.endsWith(".") ||
    ["target", "node_modules", "dist"].includes(part));
}

export interface Folder {
  path: string;
  exists: boolean;
  children: Folder[];
  total: number;
  selected: number;
  checked: boolean;
  mixed: boolean;
}

export function folderIndex(snapshot: Pick<RuntimeSnapshot, "source_dirs" | "vault_files">,
  capture: string, selection: Selection, previous?: Selection) {
  const folders = new Map<string, Folder>();
  const ensure = (path: string, exists: boolean): Folder => {
    const found = folders.get(path);
    if (found) return found;
    const folder: Folder = { path, exists, children: [], total: 0, selected: 0, checked: false, mixed: false };
    folders.set(path, folder);
    if (path) ensure(parent(path), exists).children.push(folder);
    return folder;
  };
  const root = ensure("", true);
  for (const path of snapshot.source_dirs ?? []) ensure(path, true);
  let manualOnly = 0;
  for (const file of snapshot.vault_files) {
    if (!file.rel_path.startsWith("sources/")) continue;
    const dir = parent(file.rel_path.slice(8));
    if (/\.md$/i.test(file.rel_path)) {
      ensure(dir, true).total++;
    } else if (/\.(markdown|txt)$/i.test(file.rel_path) && (selection.entire || includes(selection.rules, dir))) {
      // Explain the count difference without including these files in any automatic grant.
      manualOnly++;
    }
  }
  ensure(capture, false);
  if (!selection.entire) for (const key of selection.rules.keys()) ensure(key, false);
  const sort = new Intl.Collator(undefined, { numeric: true });
  let added = 0;
  const visit = (f: Folder, inherited: boolean) => {
    f.checked = selection.entire || (selection.rules.get(f.path) ?? inherited);
    f.selected = f.checked ? f.total : 0;
    if (f.checked && previous && !previous.entire && !includes(previous.rules, f.path)) added += f.total;
    f.children.sort((a, b) => Number(under(capture, b.path)) - Number(under(capture, a.path)) || sort.compare(a.path,b.path));
    for (const child of f.children) {
      visit(child, f.checked);
      f.total += child.total;
      f.selected += child.selected;
      f.mixed ||= child.mixed || f.checked !== child.checked;
    }
  };
  visit(root, false);
  return { folders, root, added, manualOnly, count: [...folders.values()].filter(f => f.path && f.exists).length };
}
export type FolderIndex = ReturnType<typeof folderIndex>;
