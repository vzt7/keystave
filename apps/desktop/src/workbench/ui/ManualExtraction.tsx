import { useMemo, useState } from "react";
import { Button } from "#components/ui/button";
import { Input } from "#components/ui/input";
import { buildExternalMcpOnboardPrompt } from "../agent/agentOnboardingModel.ts";
import { captureScope, showChat } from "../agent/captureStore.ts";
import { includes, parent, type Selection } from "../agent/organizerFolders.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { isByokReady } from "../settings/byokModel.ts";
import { CopyFallback, CopyFeedback, useCopyFeedback } from "./CopyFeedback.tsx";

type Props = {
  snapshot: RuntimeSnapshot;
  project: string;
  automatic?: Selection;
  current: () => boolean;
  close: () => void;
};

// The manual tab shares the sidebar's read-only planning turn. Selecting files
// here never changes which folders the automatic worker is allowed to read.
export function ManualExtraction({ snapshot, project, automatic, close, current }: Props) {
  const [picked, setPicked] = useState(() => new Set<string>());
  const [query, search] = useState("");
  const [limit, setLimit] = useState(80);
  const [confirmedPaths, review] = useState<string[]>();
  const notes = useMemo(() => snapshot.vault_files.filter(f => f.rel_path.startsWith("sources/")), [snapshot.vault_files]);
  const term = query.trim().toLowerCase();
  const matches = notes.filter(f => f.rel_path.slice(8).toLowerCase().includes(term) ||
    f.title?.toLowerCase().includes(term));
  const selected = notes.filter(f => picked.has(f.rel_path)).map(f => f.rel_path);
  const ready = !!snapshot.byok && isByokReady(snapshot.byok);
  const key = captureScope(snapshot);
  const { copy, copiedKind, manual } = useCopyFeedback(JSON.stringify([key, ready, selected, wb.currentLang]));
  const covered = (path: string) => automatic && /\.md$/i.test(path) &&
    (automatic.entire || includes(automatic.rules, parent(path.slice(8))));
  const overlap = selected.filter(covered).length;
  const all = matches.length > 0 && matches.every(f => picked.has(f.rel_path));

  function toggle(paths: string[], on: boolean) {
    const next = new Set(picked);
    for (const path of paths) {
      if (on) next.add(path);
      else next.delete(path);
    }
    setPicked(next);
  }

  function copyPrompt() {
    if (!selected.length || !current()) return;
    void copy("plan", buildExternalMcpOnboardPrompt({
      projectId: snapshot.active_project_id, projectName: project, unextractedCount: selected.length,
      selectedSources: selected, scopeKind: "selected", lang: wb.currentLang,
    }));
  }

  if (confirmedPaths && ready) {
    const valid = selected.length === confirmedPaths.length;
    return <>
      <section className="ks-org-scope">
        <h3>{t("agent.onboardConfirmScanTitle")}</h3>
        <p>{t("agent.onboardConfirmScanDesc")}</p>
        <ul className="ks-org-rules">
          {confirmedPaths.map(path => <li key={path}>{path}</li>)}
        </ul>
        {!valid && <p role="alert">{t("organizer.selectionChanged")}</p>}
      </section>
      <div className="ks-org-row justify-end">
        <Button variant="ghost" onClick={() => review(undefined)}>{t("organizer.back")}</Button>
        <Button id="extraction-send" disabled={!valid} onClick={() => {
          if (!valid || !current()) return;
          const available = new Set(wb.SNAP?.vault_files.map(f => f.rel_path));
          if (!confirmedPaths.every(path => available.has(path))) return;
          close();
          showChat();
          void hooks.extractBatchSourcesViaAgent({ sourcePaths: confirmedPaths, scopeKind: "selected" });
        }}>{t("agent.onboardConfirmSendBtn")}</Button>
      </div>
    </>;
  }

  return <>
    <p>{t(ready ? "organizer.manualHint" : "canvas.reviewExternal")}</p>
    {!notes.length ? <p>{t("organizer.manualEmpty")}</p> : <>
      <section className="ks-org-scope">
        <div className="ks-org-row">
          <Input type="search" aria-label={t("canvas.scopeSearchPlaceholder")}
            placeholder={t("canvas.scopeSearchPlaceholder")} value={query}
            onChange={e => { search(e.currentTarget.value); setLimit(80); }} />
          <Button size="sm" variant="outline" disabled={!matches.length}
            onClick={() => toggle(matches.map(f => f.rel_path), !all)}>
            {t(all ? "organizer.deselect" : query.trim() ? "organizer.selectMatches" : "organizer.selectAll")}
          </Button>
        </div>
        <div className="ks-folder-tree" role="group" aria-label={t("canvas.chooseNotes")}>
          {matches.slice(0, limit).map(({ rel_path: path, title }) =>
            <div key={path} className="ks-folder-line">
              <label title={path}>
                <input type="checkbox" className="ks-org-option" value={path} checked={picked.has(path)}
                  onChange={e => toggle([path], e.currentTarget.checked)} />
                <span className="grid min-w-0 flex-1">
                  {title && title !== path.split("/").at(-1)?.replace(/\.[^.]+$/, "") &&
                    <strong className="truncate">{title}</strong>}
                  <span className="truncate">{path.slice(8)}</span>
                </span>
                {covered(path) && <small>{t("organizer.title")}</small>}
              </label>
            </div>)}
          {limit < matches.length && <Button size="sm" variant="ghost" onClick={() => setLimit(n => n + 80)}>
            {t("organizer.more")}
          </Button>}
          {!matches.length && <p className="ks-org-empty">{t("canvas.scopeSearchEmpty")}</p>}
        </div>
        {!!overlap && <small>{tf("organizer.overlap", { n: overlap })}</small>}
      </section>
      <div className="ks-org-row flex-wrap justify-end">
        <span className="mr-auto" role="status">{tf("agent.onboardConfirmScanSelectedTarget", { n: selected.length })}</span>
        <Button id="extraction-copy" variant={ready ? "ghost" : "default"} disabled={!selected.length} onClick={copyPrompt}>
          <CopyFeedback copied={copiedKind === "plan"} label={t("doc.extractCopyMcpPrompt")} />
        </Button>
        {ready && <Button id="extraction-preview" disabled={!selected.length}
          onClick={() => { if (current()) review(selected); }}>{t("organizer.next")}</Button>}
      </div>
      {manual && <CopyFallback text={manual.text} />}
    </>}
  </>;
}
