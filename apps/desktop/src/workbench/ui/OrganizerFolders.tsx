import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "#components/ui/button";
import { Input } from "#components/ui/input";
import { Icon } from "#components/icon";
import { t, tf } from "../core/i18n.ts";
import { isImeKey } from "../core/keyboard.ts";
import { includes, invalidFolder, leaf, parent, selectTree, under, type Folder, type FolderIndex, type Selection } from "../agent/organizerFolders.ts";
import { renameCaptureFolder, setCaptureFolder } from "../agent/organizer.ts";

export const fmt = (n: number) => n.toLocaleString("en-US");
export const notes = (n: number) => tf(n === 1 ? "organizer.totalOne" : "organizer.total", { n: fmt(n) });
export interface FolderProps {
  index: FolderIndex;
  capture: string;
  project: string;
  selection: Selection;
  saving: boolean;
}

function FolderTree({ index, capture, project, selection, saving, pick, change, newFolder }: FolderProps & {
  pick?: string;
  change: (path: string, checked: boolean) => void;
  newFolder?: () => void;
}) {
  const [expanded, setExpanded] = useState(() => {
    const dirs = new Set<string>();
    for (let p = parent(capture); p; p = parent(p)) dirs.add(p);
    return dirs;
  });
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const reveal = useRef("");
  const flat = !!query.trim() || only;
  const rows = useMemo(() => {
    if (flat) {
      const words = query.toLowerCase().split(/[\s/]+/).filter(Boolean);
      return [...index.folders.values()].filter(({path}) => path && (!only || selection.rules.has(path)) &&
        words.every(word => path.toLowerCase().includes(word)) &&
        (!words.length || only || query.endsWith("/") || leaf(path).toLowerCase().includes(words.at(-1)!)));
    }
    const items: Folder[] = [];
    function visit(folder: Folder) {
      for (const child of folder.children) {
        items.push(child);
        if (expanded.has(child.path)) visit(child);
      }
    }
    visit(index.root);
    return items;
  }, [expanded, index, selection, flat, query, only]);

  useLayoutEffect(() => {
    const target = reveal.current;
    if (target) {
      const input = [...list.current!.querySelectorAll<HTMLInputElement>("input")].find(el => el.value === target);
      input?.scrollIntoView?.({block: "center"});
      input?.focus({ preventScroll: true });
      reveal.current = "";
    } else if (list.current) list.current.scrollTop = 0;
  }, [query, only, flat]);

  function locate(path: string) {
    const dirs = new Set(expanded);
    for (let p = parent(path); p; p = parent(p)) dirs.add(p);
    setExpanded(dirs);
    reveal.current = path;
    setQuery("");
    setOnly(false);
  }
  const find = only ? t("organizer.findSelected") : tf("organizer.find", { n: fmt(index.count) });
  // The root is indexed too. A lone Inbox needs no search or selection filter.
  const single = pick === undefined && index.folders.size === 2 && !flat;
  return <div className="ks-folder-browser">
    {!single && <div className="ks-org-row">
      <div className="ks-folder-search">
        <Icon name="search" />
        <Input ref={search} type="text" value={query} aria-label={find} placeholder={find} autoComplete="off"
          onChange={e => setQuery(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key === "Escape" && query && !isImeKey(e.nativeEvent)) {
              e.preventDefault(); e.stopPropagation(); setQuery("");
            }
          }} />
        {query && <Button size="icon-xs" variant="ghost" aria-label={t("organizer.clearQuery")}
          onClick={() => { setQuery(""); search.current?.focus(); }}><Icon name="close" /></Button>}
      </div>
      {newFolder ? <Button id="capture-create" variant="outline" size="sm" disabled={saving} onClick={newFolder}>
        <Icon name="folderPlus" />{t("capture.newFolder")}</Button> :
        <Button id="organizer-selected" variant={only ? "secondary" : "outline"} size="sm" aria-pressed={only}
          onClick={() => { setQuery(""); setOnly(!only); }}>{only && <Icon name="check" />}{t("organizer.selectedOnly")}</Button>}
    </div>}
    <div className="ks-folder-tree" data-single={single} ref={list} role="group" aria-label={t(pick ? "capture.location" : "organizer.folder")}>
      {!rows.length && <p className="ks-org-empty">{t(only && !query ? "organizer.emptyFolder" : "organizer.noResults")}</p>}
      {rows.map(({ path, total, selected, children, checked, mixed, exists }) => {
        const open = expanded.has(path);
        const partial = pick === undefined && !only && mixed;
        const selectedHere = pick === undefined ? checked && !partial : pick === path;
        const excluded = only && selection.rules.get(path) === false;
        return <div key={path} className="ks-folder-line" data-flat={flat}
          style={{ paddingInlineStart: flat ? 0 : Math.min(path.split("/").length - 1, 6) * 1.2 + "em" }}>
          {!single && !flat && (children.length ?
            <Button variant="ghost" size="icon-xs" aria-expanded={open} aria-label={tf(open ? "organizer.collapse" : "organizer.expand", { path })}
              onClick={() => {
                const dirs = new Set(expanded);
                if (open) dirs.delete(path); else dirs.add(path);
                setExpanded(dirs);
              }}><Icon name="chevronDown" className={open ? "" : "-rotate-90"} /></Button> :
            <span className="size-6 shrink-0" />)}
          <label title={path}>
            <input type={pick === undefined ? "checkbox" : "radio"} name={pick === undefined ? undefined : "capture-location"}
              className="ks-org-option" aria-label={path} value={path} checked={selectedHere}
              ref={el => { if (el) el.indeterminate = partial; }}
              disabled={saving || (invalidFolder(path) && (pick !== undefined || !checked)) || (pick !== undefined && !exists && path !== capture)}
              onChange={e => change(path, e.currentTarget.checked)} />
            <Icon name={open && !flat && children.length ? "folderOpen" : "folder"} />
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2">
                <span>{leaf(path)}</span>
                {path === capture && <span className="ks-org-tag">{t("capture.title")}</span>}
                {excluded && <span className="ks-org-tag">{t("organizer.excludes")}</span>}
                {!exists && <small>{t(under(capture, path) ? "capture.onSave" : "organizer.noFolder")}</small>}
              </span>
              {flat && <small>{[project, parent(path)].filter(Boolean).join("/").split("/").join(" / ")}</small>}
            </span>
            {(!single || total > 0) && <small>{partial && selected > 0 ? fmt(selected) + " / " : ""}{notes(total)}</small>}
          </label>
          {flat && <Button size="icon-xs" variant="ghost" aria-label={tf("organizer.locate", {path})} onClick={() => locate(path)}>
            <Icon name="chevronDown" className="-rotate-90" /></Button>}
        </div>;
      })}
    </div>
  </div>;
}

export function ScopePicker(props: FolderProps & { change: (selection: Selection) => void }) {
  const { selection, change, capture, index, saving } = props;
  const { entire, rules } = selection;
  const total = index.root.selected;
  const chosen = entire || rules.size > 0;
  return <section className="ks-org-scope">
    <div className="ks-org-row justify-between flex-wrap">
      <h3>{t("organizer.scope")}</h3>
      <small role="status" className={chosen ? undefined : "ks-org-warning"}>
        {total ? tf("organizer.selected", { notes: notes(total) }) :
          t(chosen ? "organizer.pendingFirst" : "organizer.emptyFolder")}
      </small>
    </div>
    <div className="ks-org-modes">
      {[false, true].map(all => <label key={String(all)}>
        <input id={all ? "organizer-all" : "organizer-one"} type="radio" name="organizer-mode" className="ks-org-option"
          checked={entire === all} disabled={saving} onChange={() => change({ entire: all, rules })} />
        {t(all ? "organizer.all" : "organizer.folder")}{all && index.root.total > 0 && <small>{notes(index.root.total)}</small>}
      </label>)}
    </div>
    {!entire && <FolderTree {...props} change={(path, flag) => change({ entire, rules: selectTree(rules, path, flag) })} />}
    <small>
      <span className="block">{t(entire ? "organizer.allHint" : "organizer.folderHint")}</span>
      {index.manualOnly
        ? tf(index.manualOnly === 1 ? "organizer.manualOnlyOne" : "organizer.manualOnly", { n: fmt(index.manualOnly) })
        : t("organizer.manualOnlyHint")}
    </small>
    {!entire && rules.size > 0 && !includes(rules, capture) &&
      <small role="status" className="ks-org-warning">{tf("organizer.notIncluded", { path: capture })}</small>}
  </section>;
}

export function DestinationPicker(props: FolderProps & {
  enabled: boolean;
  files: Set<string>;
  close: () => void;
  submit: (fn: () => Promise<unknown>, dismiss?: boolean) => Promise<boolean>;
  clearError: () => void;
  editing: boolean;
  setEditing: (v: boolean) => void;
}) {
  const { index, capture, project, saving, submit, clearError, close, editing, setEditing } = props;
  const [chosen, setChosen] = useState(capture);
  const [value, setValue] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const current = index.folders.get(capture)!;
  const prefix = parent(capture);
  const path = creating ? value : [prefix, value].filter(Boolean).join("/");
  const taken = path !== capture && (index.folders.get(path)?.exists || props.files.has("sources/" + path));
  const invalid = invalidFolder(path) || (!creating && value.includes("/"));
  const disabled = saving || invalid || taken || !value || path === capture;
  const pick = index.folders.has(chosen) ? chosen : capture;
  const excluded = props.enabled && !props.selection.entire && !includes(props.selection.rules, pick);
  useLayoutEffect(() => {
    if (editing) { field.current?.focus(); field.current?.select(); }
  }, [editing]);
  function edit(mode: "rename" | "create" | "cancel") {
    setValue(mode === "rename" ? leaf(capture) : "");
    setCreating(mode === "create");
    setEditing(mode !== "cancel");
    setConfirm(false);
    clearError();
  }
  async function apply(approved = false) {
    if (disabled) return;
    if (creating) return submit(() => setCaptureFolder(capture, path, true));
    if (current.exists && !(approved && confirm)) { setConfirm(true); return; }
    const ok = await submit(() => current.exists ? renameCaptureFolder(capture, path) : setCaptureFolder(capture, path, true), false);
    if (ok) { setChosen(path); edit("cancel"); }
  }
  const fieldNode = <Input id="capture-folder-input" ref={field} autoComplete="off" spellCheck={false}
    aria-label={t(creating ? "capture.newPath" : "capture.folderName")} value={value} disabled={saving}
    placeholder={t(creating ? "organizer.folderPlaceholder" : "capture.folderName")}
    onChange={e => { setValue(e.currentTarget.value); setConfirm(false); clearError(); }}
    onKeyDown={e => {
      if (isImeKey(e.nativeEvent)) return;
      if (e.key === "Enter") { e.preventDefault(); if (!e.repeat && !confirm) void apply(); }
    }} />;
  const actions = <div className="ks-org-row ks-org-edit-actions">
    <Button id="capture-rename-cancel" size="sm" variant="ghost" disabled={saving} onClick={() => edit("cancel")}>{t("modal.cancelBtn")}</Button>
    <Button id="capture-rename-confirm" size="sm" disabled={disabled} onClick={() => void apply(confirm)}>
      {t(confirm ? "capture.confirmRename" : creating ? "capture.useNew" : "capture.confirm")}
    </Button>
  </div>;
  return <div className="ks-location grid gap-4 min-w-0" onKeyDownCapture={e => {
    if (e.key === "Escape" && editing) {
      e.preventDefault(); e.stopPropagation();
      if (!saving && !isImeKey(e.nativeEvent)) edit("cancel");
    }
  }}>
    <div className="grid gap-1">
      <div className="ks-org-row justify-between"><small>{t("capture.current")}</small>{!current.exists && <small>{t("capture.onSave")}</small>}</div>
      <div className="ks-org-row flex-wrap">
        <Icon name="folder" /><span>{[project, ...prefix.split("/")].filter(Boolean).join(" / ")} /</span>
        {editing && !creating ? <div className="ks-org-row ks-org-inline">{fieldNode}{!confirm && actions}</div> :
          <Button variant="ghost" id="capture-rename" size="sm" title={t("capture.rename")} disabled={saving || editing}
            onClick={() => edit("rename")}><span className="truncate">{leaf(capture)}</span><Icon name="edit" /></Button>}
      </div>
      {creating && <div className="grid gap-2">
        <h3>{t("capture.newPath")}</h3>{fieldNode}<p>{t("capture.relative")}</p>{actions}
      </div>}
      {editing && !creating && !value.trim() && <p role="alert">{t("capture.enterName")}</p>}
      {editing && !!value.trim() && (invalid || taken) && <p role="alert">
        {t(taken ? "capture.taken" : creating ? "organizer.invalid" : "capture.invalidName")}
      </p>}
      {confirm && <div className="ks-org-row flex-wrap" role="status">
        <p className="ks-org-warning">{tf("capture.renameImpact", { from: leaf(capture), to: value, n: fmt(current.total) })}</p>
        {actions}
      </div>}
    </div>
    <FolderTree {...props} pick={pick} saving={saving || editing} change={setChosen} newFolder={() => edit("create")} />
    {!editing && <div className="ks-org-summary" aria-live="polite">
      <p>{t("capture.willSave")}　<strong>{pick}</strong></p>
      <p className={excluded ? "ks-org-warning" : ""}>{t(excluded ? "capture.keepExcluded" : "capture.keep")}</p>
    </div>}
    {!editing && <div className="ks-org-row justify-end">
      <Button variant="ghost" disabled={saving} onClick={close}>{t("modal.cancelBtn")}</Button>
      <Button id="capture-use" disabled={saving || (pick !== capture && !index.folders.get(pick)?.exists)}
        onClick={() => pick === capture ? close() : void submit(() => setCaptureFolder(capture, pick, false))}>
        {t(pick === capture ? "organizer.doneBtn" : "capture.use")}
      </Button>
    </div>}
  </div>;
}
