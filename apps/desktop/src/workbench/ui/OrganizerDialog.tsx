import { useRef, useState } from "react";
import { Icon } from "#components/icon";
import { Button } from "#components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "#components/ui/dialog";
import { Input } from "#components/ui/input";
import { Switch } from "#components/ui/switch";
import { captureScope } from "../agent/captureStore.ts";
import { acknowledgeReview, configureOrganizer, organizerStore, retryOrganizer } from "../agent/organizer.ts";
import { navigateForAgent } from "../agent/agentFeedActions.ts";
import { t, tf } from "../core/i18n.ts";
import { hooks } from "../core/hooks.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { activeProjectDisplayLabel } from "../editor/createDocModel.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";

export function modelIdentity(snapshot: RuntimeSnapshot | null) {
  const cfg = snapshot?.byok?.effective_config;
  return JSON.stringify([cfg?.provider, cfg?.base_url, cfg?.model, cfg?.enabled, snapshot?.agent_permission]);
}

function modelLabel(snapshot: RuntimeSnapshot) {
  const cfg = snapshot.byok?.effective_config;
  if (!cfg?.model) return "";
  let host = cfg.provider;
  try { host = new URL(cfg.base_url).host || host; } catch { /* Show the provider name only. */ }
  return cfg.model + " (" + host + ")";
}

interface Props {
  state: ReturnType<typeof organizerStore.getState>;
  snapshot: RuntimeSnapshot;
  close: () => void;
  openSource: (path: string) => void;
}

export function OrganizerDialog({ state, snapshot, close, openSource }: Props) {
  const [enabled, setEnabled] = useState(state.enabled);
  const [folder, setFolder] = useState(state.folder);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [limit, setLimit] = useState(20);
  const initialModel = useRef(modelIdentity(snapshot));
  const scope = state.project;
  const model = modelLabel(snapshot);
  // Derive review destinations from the actual graph. Model-written review
  // text must never supply navigation instructions or composer text.
  const citations = new Map<string, Set<string>>();
  if (state.review.length) {
    for (const node of snapshot.scene.nodes) {
      if (node.branch_id !== "main") continue;
      for (const citation of node.sources ?? []) {
        const path = citation.split("#L", 1)[0];
        if (!citations.has(path)) citations.set(path, new Set());
        citations.get(path)!.add(node.node_id);
      }
    }
  }
  function discuss(ids: Set<string>) {
    if (scope !== captureScope(wb.SNAP)) return;
    const related = new Set(ids);
    for (const edge of snapshot.scene.edges) {
      if (edge.branch_id !== "main") continue;
      if (ids.has(edge.source_id)) related.add(edge.target_id);
      if (ids.has(edge.target_id)) related.add(edge.source_id);
    }
    close();
    hooks.discussNodesWithAgent([...related].slice(0, 12));
  }
  const edited = folder !== state.folder || enabled !== state.enabled;
  const canRetry = state.retryable && state.enabled && state.ready && !state.busy && !edited;
  const all = !folder.trim();
  const invalid = folder !== folder.trim() || (!all && (/[:#"\\\p{Cc}]/u.test(folder) ||
    folder.split("/").some(part => !part || part.startsWith(".") || ["target", "node_modules", "dist"].includes(part))));
  const applied = enabled ? all ? "organizer.confirmAll" : "organizer.authorize" :
    state.enabled ? "organizer.pause" : "capture.save";

  async function submit(retry = false) {
    if (saving || scope !== captureScope(wb.SNAP) || scope !== organizerStore.getState().project ||
        initialModel.current !== modelIdentity(wb.SNAP)) return;
    setSaving(true);
    setError("");
    try {
      if (retry) await retryOrganizer();
      else await configureOrganizer(enabled, folder.trim());
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
      <DialogContent id="organizer-dialog" className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("organizer.title")}</DialogTitle>
          <DialogDescription>{tf("organizer.project", { project: activeProjectDisplayLabel(snapshot) })}</DialogDescription>
        </DialogHeader>
        <label className="grid min-w-0 gap-2 text-xs">
          {t("organizer.scope")}
          <Input id="organizer-folder" value={folder} placeholder={t("organizer.all")}
            autoComplete="off" spellCheck={false} disabled={saving} aria-invalid={invalid}
            onChange={ev => setFolder(ev.currentTarget.value)} />
          <span className="leading-relaxed text-muted-foreground">{t("organizer.folderHint")}</span>
          {invalid && <span role="alert">{t("organizer.invalid")}</span>}
        </label>
        <div className="grid min-w-0 gap-2">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="organizer-enable" className="text-sm font-medium">{t("organizer.title")}</label>
            <Switch nativeButton render={<button type="button" />} id="organizer-enable"
              checked={enabled} disabled={saving || (!enabled && !state.ready)}
              onCheckedChange={checked => setEnabled(checked)} />
          </div>
          {model && <span className="ks-capture-model"><Icon name="chip" />{model}</span>}
          <p className="text-xs leading-relaxed text-muted-foreground">{t("organizer.disclosure")}</p>
          {!state.ready && (
            <>
              <p className="text-xs leading-relaxed">{tf("organizer.requirements", {
                risky: t("onboarding.permConfirmRisky"), auto: t("onboarding.permAutonomous"),
              })}</p>
              <Button className="justify-self-start" variant="outline" size="sm"
                onClick={() => { close(); openSettingsModalAtTab("byok"); }}>
                {t("organizer.modelSettings")}
              </Button>
            </>
          )}
        </div>
        <div className="ks-organizer-state" aria-live="polite">
          {state.busy && <p>{t("organizer.busy")} {state.busy}</p>}
          {state.pending > 0 && <p>{tf("organizer.pending", { n: state.pending })}</p>}
          {state.last && <p>{t("organizer.done")} {tf("organizer.summary", {
            nodes: state.last.nodes, edges: state.last.edges,
          })} ({state.last.path})</p>}
          {state.error && <p role="alert">{state.error}</p>}
          {state.review.length > 0 && (
            <>
              <p>{tf("organizer.review", { n: state.review.length })}　{t("organizer.reviewHint")}</p>
              <div className="ks-organizer-reviews">
                {state.review.slice(0, limit).map(({ path, reason, id }, i) => {
                  const available = snapshot.vault_files.some(file => file.rel_path === path);
                  const ids = citations.get(path);
                  const first = ids?.values().next().value;
                  return (
                    <div key={id ?? i} className="ks-review-item">
                      <button type="button" disabled={!available} onClick={() => { close(); openSource(path); }}>
                        <span>{path}</span>
                        <span>{reason}</span>
                      </button>
                      <div className="flex flex-wrap gap-1">
                        {first && <Button size="sm" variant="ghost" className="ks-review-canvas"
                          onClick={() => { close(); void navigateForAgent("focus_node", first, false); }}>
                          {t("capture.openCanvas")}
                        </Button>}
                        {ids && <Button size="sm" variant="ghost" className="ks-review-chat" onClick={() => discuss(ids)}>
                          {t("canvas.discussSelection")}
                        </Button>}
                        {id && <Button size="sm" variant="ghost" className="ks-review-done" disabled={saving}
                          onClick={async () => {
                            if (scope !== captureScope(wb.SNAP)) return;
                            setSaving(true);
                            setError("");
                            try { await acknowledgeReview(id); }
                            catch (e) { setError(String(e)); }
                            finally { setSaving(false); }
                          }}>{t("organizer.checked")}</Button>}
                      </div>
                    </div>
                  );
                })}
                {limit < state.review.length && (
                  <Button variant="ghost" size="sm" onClick={() => setLimit(n => n + 20)}>{t("organizer.more")}</Button>
                )}
              </div>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
        <DialogFooter>
          {canRetry && (
            <Button variant="ghost" id="organizer-retry" disabled={saving} onClick={() => void submit(true)}>
              {t("organizer.retry")}
            </Button>
          )}
          <Button variant="ghost" disabled={saving} onClick={close}>{t("modal.cancelBtn")}</Button>
          <Button id="organizer-apply" disabled={!edited || invalid || saving || (enabled && !state.ready)}
            onClick={() => void submit()}>
            {t(saving ? "capture.saving" : applied)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
