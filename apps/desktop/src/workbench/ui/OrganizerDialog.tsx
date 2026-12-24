import { useRef, useState } from "react";
import { Icon } from "#components/icon";
import { Button } from "#components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "#components/ui/dialog";
import { Input } from "#components/ui/input";
import { Switch } from "#components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#components/ui/tabs";
import { SEMANTIC_RECALL_PLUGIN_ID } from "../../plugins/semanticRecallPlugin.ts";
import { captureScope } from "../agent/captureStore.ts";
import { acknowledgeReview, configureOrganizer, organizerStore, retryOrganizer, type OrganizerProgress } from "../agent/organizer.ts";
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
  tone: string;
  label: string;
  close: () => void;
  openSource: (path: string) => void;
}

function ProgressRow({ label, current, total }: { label: string; current: number; total: number }) {
  return (
    <div className="ks-organizer-count">
      <span>{label}</span>
      {total > 0 ? <progress aria-label={label} max={total} value={current} /> : <span />}
      <span>{total ? `${current} / ${total}` : "0"}</span>
    </div>
  );
}

function Progress({ progress: p }: { progress: OrganizerProgress }) {
  // Extraction invalidates the previous plan. Wait for the new count before
  // reporting zero links or showing a 0/0 candidate progress bar.
  const planned = p.phase !== "scan" && (p.phase !== "extract" || p.checks > 0 || p.links > 0);
  const count = (current: number, total: number) => current === total ? current : `${current} / ${total}`;
  return (
    <section id="organizer-progress" aria-label={t("organizer.progress")} data-phase={p.phase}>
      {p.phase === "idle" ? (
        <dl className="ks-organizer-totals">
          <div><dt>{t("organizer.extractedNotes")}</dt><dd>{count(p.extracted, p.total)}</dd></div>
          <div><dt>{t("organizer.linkCount")}</dt><dd>{p.links}</dd></div>
          {p.checks > 0 && <div><dt>{t("organizer.checkedPairs")}</dt><dd>{count(p.checked, p.checks)}</dd></div>}
        </dl>
      ) : (
        <>
          <ProgressRow label={t("organizer.extractedNotes")} current={p.extracted} total={p.total} />
          {planned && p.checks > 0 && <ProgressRow label={t("organizer.checkedPairs")} current={p.checked} total={p.checks} />}
          {planned && <p>{tf("organizer.links", { n: p.links })}</p>}
        </>
      )}
      {p.vectors && <ProgressRow label={t("organizer.vectorIndex")} current={p.vectors.indexed} total={p.vectors.total} />}
    </section>
  );
}

function Reviews({ state, snapshot, close, openSource, saving, acknowledge }: Pick<Props, "state" | "snapshot" | "close" | "openSource"> & {
  saving: boolean;
  acknowledge: (id: string) => void;
}) {
  const [limit, setLimit] = useState(20);
  const scope = state.project;
  // Derive review destinations from the actual graph. Model-written review
  // text must never supply navigation instructions or composer text.
  const citations = new Map<string, Set<string>>();
  for (const node of snapshot.scene.nodes) {
    if (node.branch_id !== "main") continue;
    for (const citation of node.sources ?? []) {
      const path = citation.split("#L", 1)[0];
      if (!citations.has(path)) citations.set(path, new Set());
      citations.get(path)!.add(node.node_id);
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
    hooks.discussNodesWithAgent([...related]);
  }
  return (
    <section className="ks-organizer-reviews" aria-label={tf("organizer.review", { n: state.review.length })}>
      {state.review.slice(0, limit).map(({ path, reason, id }, i) => {
        const available = snapshot.vault_files.some(file => file.rel_path === path);
        const ids = citations.get(path);
        const first = ids?.values().next().value;
        return (
          <div key={id ?? i} className="ks-review-item">
            <p>{reason}</p>
            <button type="button" className="ks-review-source" title={path} disabled={!available || saving}
              onClick={() => { close(); openSource(path); }}>
              <Icon name="sourceNote" />
              {available && <span>{t("organizer.source")}</span>}
              <span className="truncate">{path}</span>
            </button>
            {(first || id) && (
              <div className="flex flex-wrap items-center gap-1">
                {first && <Button size="sm" variant="ghost" className="ks-review-canvas" disabled={saving}
                  onClick={() => { close(); void navigateForAgent("focus_node", first, false); }}>
                  <Icon name="networkHub" />{t("capture.openCanvas")}
                </Button>}
                {ids && <Button size="sm" variant="ghost" className="ks-review-chat" disabled={saving} onClick={() => discuss(ids)}>
                  <Icon name="chat" />{t("canvas.discussSelection")}
                </Button>}
                {id && <Button size="sm" variant="outline" className="ks-review-done ml-auto" disabled={saving}
                  title={t("organizer.reviewHint")} onClick={() => acknowledge(id)}>
                  <Icon name="check" />{t("organizer.checked")}
                </Button>}
              </div>
            )}
          </div>
        );
      })}
      {limit < state.review.length && (
        <Button variant="ghost" size="sm" onClick={() => setLimit(n => n + 20)}>{t("organizer.more")}</Button>
      )}
    </section>
  );
}

function invalidFolder(folder: string) {
  return !folder || folder !== folder.trim() || /[:#"\\\p{Cc}]/u.test(folder) ||
    folder.split("/").some(part => !part || part.startsWith(".") || ["target", "node_modules", "dist"].includes(part));
}

export function OrganizerDialog(props: Props) {
  const { state, snapshot, close, tone, label } = props;
  const [settings, setSettings] = useState(!state.enabled && !state.review.length);
  const [enabled, setEnabled] = useState(state.enabled);
  // Only the explicit scope choice may grant project-wide access. An empty
  // text field is an unfinished path, even if the host encodes "all" as "".
  const [all, setAll] = useState(state.folder === "");
  const [folder, setFolder] = useState(state.folder || "Inbox");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const initialModel = useRef(modelIdentity(snapshot));
  const scope = state.project;
  const model = modelLabel(snapshot);
  const showVectors = state.progress?.vectors || wb.pluginHost?.getPlugin(SEMANTIC_RECALL_PLUGIN_ID)?.enabled;
  const pausing = state.enabled && !enabled;
  const destination = pausing ? state.folder : all ? "" : folder;
  const edited = destination !== state.folder || enabled !== state.enabled;
  const invalid = !pausing && !all && invalidFolder(folder);
  const canRetry = state.retryable && state.enabled && state.ready && !state.busy;
  const applied = !enabled ? pausing ? "organizer.pause" : "capture.save"
    : all ? "organizer.confirmAll" : state.enabled ? "organizer.authorizeChange" : "organizer.authorize";
  const reviewLabel = tf("organizer.review", { n: state.review.length });
  const canReturn = state.enabled || state.review.length > 0;
  const showApply = edited || invalid;
  const chooseModel = !state.ready && !showApply;
  const project = activeProjectDisplayLabel(snapshot);
  const subtitle = settings ? project : `${project} / ${state.folder || t("organizer.all")}`;

  async function submit(operation: () => Promise<unknown>, dismiss = true) {
    if (saving || scope !== captureScope(wb.SNAP) || scope !== organizerStore.getState().project ||
        initialModel.current !== modelIdentity(wb.SNAP)) return;
    setSaving(true);
    setError("");
    try {
      await operation();
      if (dismiss) close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  function changeView(next: boolean) {
    setEnabled(state.enabled);
    setFolder(state.folder || "Inbox");
    setAll(state.folder === "");
    setError("");
    setSettings(next);
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
      {/* On short screens the authorization button follows the disclosure.
          Long review lists scroll independently of the overview actions. */}
      <DialogContent id="organizer-dialog" className={`max-h-[calc(100vh-2rem)] grid-cols-1 sm:max-w-lg ${
        settings ? "grid-rows-[auto_max-content_auto] overflow-y-auto" : "grid-rows-[auto_minmax(0,1fr)_auto]"
      }`}>
        <DialogHeader className="min-w-0 pr-8">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle>{t(settings && state.enabled ? "organizer.settings" : "organizer.title")}</DialogTitle>
            {!settings && <span className="ks-status-chip" data-tone={tone} role="status">{label}</span>}
          </div>
          <DialogDescription className="truncate" title={subtitle}>{subtitle}</DialogDescription>
        </DialogHeader>
        <div key={settings ? "settings" : "overview"} className="ks-organizer-body">
          {(error || state.error) && <p role="alert">{error || state.error}</p>}
          {settings ? (
            <>
              {state.reauthorize && <p role="status">{t("organizer.renewHint")}</p>}
              <div className="grid gap-1">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="organizer-enable" className="text-sm font-medium text-foreground">{t("organizer.background")}</label>
                  <Switch nativeButton render={<button type="button" />} id="organizer-enable"
                    checked={enabled} disabled={saving || (!enabled && !state.ready)}
                    onCheckedChange={checked => setEnabled(checked)} />
                </div>
                <p>{pausing ? tf("organizer.pauseHint", { folder: state.folder || "Inbox" }) : t("organizer.benefit")}</p>
              </div>
              {!pausing && (
                <Tabs className="min-w-0 gap-2" value={all ? "all" : "folder"} onValueChange={v => setAll(v === "all")}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">{t("organizer.scope")}</span>
                    <TabsList aria-label={t("organizer.scope")} className="gap-0 p-0.5">
                      <TabsTrigger id="organizer-one" value="folder" disabled={saving}>{t("organizer.folder")}</TabsTrigger>
                      <TabsTrigger id="organizer-all" value="all" disabled={saving}>{t("organizer.all")}</TabsTrigger>
                    </TabsList>
                  </div>
                  <TabsContent value="folder" className="grid gap-2">
                    <Input id="organizer-folder" aria-label={t("organizer.folder")} value={folder}
                      aria-describedby="organizer-path-hint" placeholder={t("organizer.folderPlaceholder")}
                      autoComplete="off" spellCheck={false} disabled={saving} aria-invalid={invalid}
                      onChange={ev => setFolder(ev.currentTarget.value)} />
                    <p id="organizer-path-hint" role={invalid ? "alert" : undefined}>
                      {t(!invalid ? "organizer.folderHint" : !folder.trim() ? "organizer.emptyFolder" : "organizer.invalid")}
                    </p>
                  </TabsContent>
                  <TabsContent value="all">{t("organizer.allHint")}</TabsContent>
                </Tabs>
              )}
              {!state.ready && !pausing && (
                <p>{tf("organizer.requirements", {
                  risky: t("onboarding.permConfirmRisky"), auto: t("onboarding.permAutonomous"),
                })}</p>
              )}
              {enabled && (
                <div className="ks-organizer-consent">
                  {model && <span className="ks-capture-model"><Icon name="chip" />{model}</span>}
                  <p>{t("organizer.disclosure")}</p>
                  <p>{t("organizer.cost")}</p>
                  {showVectors && <p>{t("organizer.vectorDisclosure")}</p>}
                </div>
              )}
            </>
          ) : (
            <>
              {state.enabled && state.progress && <Progress progress={state.progress} />}
              {state.busy && state.progress?.phase !== "link" && (
                <p className="truncate" title={state.busy}>{t("organizer.busy")} {state.busy}</p>
              )}
              {state.review.length > 0 ? (
                <>
                  {label !== reviewLabel && <h3 className="font-medium text-foreground">{reviewLabel}</h3>}
                  <Reviews {...props} saving={saving} acknowledge={id => void submit(() => acknowledgeReview(id), false)} />
                </>
              ) : state.last ? (
                <p className="ks-organizer-last" title={state.last.path}>
                  {t("organizer.done")} · {tf("organizer.summary", { nodes: state.last.nodes, edges: state.last.edges })}
                </p>
              ) : state.enabled && state.ready && state.progress?.total === 0 && !state.error && <p>{t("organizer.empty")}</p>}
            </>
          )}
        </div>
        <DialogFooter className="flex-row flex-wrap items-center justify-end">
          {settings ? (
            <>
              <Button id="organizer-back" variant={chooseModel || showApply ? "ghost" : "default"}
                disabled={saving} onClick={() => canReturn ? changeView(false) : close()}>
                {t(edited ? "modal.cancelBtn" : canReturn ? "organizer.back" : "organizer.close")}
              </Button>
              {chooseModel && (
                <Button disabled={saving} onClick={() => { close(); openSettingsModalAtTab("byok"); }}>
                  {t("organizer.modelSettings")}<Icon name="arrowRight" />
                </Button>
              )}
              {showApply && (
                <Button id="organizer-apply" disabled={invalid || saving || (enabled && !state.ready)}
                  onClick={() => void submit(() => configureOrganizer(enabled, destination))}>
                  {t(saving ? "capture.saving" : applied)}
                </Button>
              )}
            </>
          ) : (
            <>
              <Button variant="ghost" id="organizer-edit" disabled={saving} onClick={() => changeView(true)}>
                <Icon name="sliders" />{t("organizer.settings")}
              </Button>
              {canRetry ? (
                <Button id="organizer-retry" disabled={saving} onClick={() => void submit(retryOrganizer)}>{t("organizer.retry")}</Button>
              ) : (
                <Button disabled={saving} onClick={close}>{t("organizer.close")}</Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
