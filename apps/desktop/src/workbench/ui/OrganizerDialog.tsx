import { useMemo, useRef, useState } from "react";
import { Icon } from "#components/icon";
import { Select, SelectContent, SelectItem, SelectTrigger } from "#components/ui/select";
import { Button } from "#components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "#components/ui/dialog";
import { destinationOf, equalSelection, folderIndex, selectionOf, selectTree } from "../agent/organizerFolders.ts";
import { DestinationPicker, fmt, ScopePicker } from "./OrganizerFolders.tsx";
import { OrganizerLinks, type Browse } from "./OrganizerLinks.tsx";
import { SEMANTIC_RECALL_PLUGIN_ID } from "../../plugins/semanticRecallPlugin.ts";
import { EmbeddingModelActions } from "./EmbeddingModelActions.tsx";
import { currentEmbeddingChoice } from "../agent/embeddingSetup.ts";
import { captureScope } from "../agent/captureStore.ts";
import { acknowledgeReview, configureOrganizer, organizerRequirements, pauseOrganizer, organizerStore, retryOrganizer, type Retrieval, type OrganizerProgress } from "../agent/organizer.ts";
import { navigateForAgent } from "../agent/agentFeedActions.ts";
import { t, tf } from "../core/i18n.ts";
import { hooks } from "../core/hooks.ts";
import { readHostSemanticSettings } from "../core/semanticSourceConsent.ts";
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
  view?: "destination" | "include" | "review";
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

function Progress({ progress: p, local }: { progress: OrganizerProgress; local: boolean }) {
  // Extraction invalidates the previous plan. Wait for the new count before
  // reporting zero links or showing a 0/0 candidate progress bar.
  const planned = p.phase !== "scan" && (p.phase !== "extract" || p.checks > 0 || p.links > 0);
  return (
    <section id="organizer-progress" aria-label={t("organizer.progress")} data-phase={p.phase}>
      {p.phase === "idle" ? (
        <h3>{tf("organizer.finished", { n: fmt(p.extracted) })}</h3>
      ) : (
        <>
          <ProgressRow label={t("organizer.extractedNotes")} current={p.extracted} total={p.total} />
          {planned && p.checks > 0 && <ProgressRow label={t("organizer.checkedPairs")} current={p.checked} total={p.checks} />}
          {planned && <p>{tf("organizer.links", { n: p.links })}</p>}
        </>
      )}
      {local && p.model ? (
        <p role="status">{t(p.model === "downloading" ? "organizer.modelDownloading" :
          p.model === "missing" ? "organizer.modelMissing" : "organizer.modelOffline")}</p>
      ) : p.vectors && (!local || p.vectors.indexed < p.vectors.total) && (
        <ProgressRow label={t(local ? "organizer.localIndex" : "organizer.vectorIndex")} current={p.vectors.indexed} total={p.vectors.total} />
      )}
      {!local && p.phase === "idle" && p.vectors && p.vectors.indexed < p.vectors.total && <p>{t("organizer.partialIndex")}</p>}
    </section>
  );
}

type Finding = Props["state"]["review"][number];
const findingKey = (item: Finding) => item.id ?? JSON.stringify([item.path, item.reason]);

function Reviews({ state, snapshot, close, openSource, saving, acknowledge, selected, choose }: Pick<Props, "state" | "snapshot" | "close" | "openSource"> & {
  saving: boolean;
  acknowledge: (id: string) => void;
  selected?: Finding;
  choose: (key: string) => void;
}) {
  const [limit, setLimit] = useState(20);
  const scope = state.project;
  if (!selected) return <>
    <div className="ks-org-list">
      {state.review.slice(0, limit).map((row, i) =>
        <button type="button" key={row.id ?? i} className="ks-review-row" title={row.path} disabled={saving}
          onClick={() => choose(findingKey(row))}>
          <span><strong>{row.reason}</strong><small>{row.path}</small></span>
          <Icon name="chevronDown" className="-rotate-90" />
        </button>)}
    </div>
    {limit < state.review.length && (
      <Button variant="ghost" size="sm" onClick={() => setLimit(n => n + 20)}>{t("organizer.more")}</Button>
    )}
  </>;
  const { path, reason, id } = selected;
  // Derive review destinations from the actual graph. Model-written review
  // text must never supply navigation instructions or composer text.
  const available = snapshot.vault_files.some(file => file.rel_path === path);
  const ids = new Set(snapshot.scene.nodes.filter(node => node.branch_id === "main" &&
    node.sources?.some(citation => citation.split("#L", 1)[0] === path)).map(node => node.node_id));
  const first = ids.values().next().value;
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
    <section className="ks-review-item">
      <p>{reason}</p>
      {path && <button type="button" className="ks-review-source" title={path} disabled={!available || saving}
        onClick={() => { close(); openSource(path); }}>
        <Icon name="sourceNote" />
        {available && <span>{t("organizer.source")}</span>}
        <span className="truncate">{path}</span>
      </button>}
      {(first || id) && (
        <div className="flex flex-wrap items-center gap-1">
          {first && <Button size="sm" variant="ghost" className="ks-review-canvas" disabled={saving}
            onClick={() => { close(); void navigateForAgent("focus_node", first, false); }}>
            <Icon name="networkHub" />{t("capture.openCanvas")}
          </Button>}
          {first && <Button size="sm" variant="ghost" className="ks-review-chat" disabled={saving} onClick={() => discuss(ids)}>
            <Icon name="chat" />{t("canvas.discussSelection")}
          </Button>}
          {id && <Button size="sm" variant="outline" className="ks-review-done ml-auto" disabled={saving}
            title={t("organizer.reviewHint")} onClick={() => acknowledge(id)}>
            <Icon name="check" />{t("organizer.checked")}
          </Button>}
        </div>
      )}
    </section>
  );
}

type Screen = "overview" | "review" | "settings" | "confirm" | "pause" | "destination";

export function OrganizerDialog(props: Props) {
  const { state, snapshot, close, tone, label, view } = props;
  const capture = destinationOf(state);
  const canReturn = state.enabled || state.review.length > 0;
  const [screen, setScreen] = useState<Screen>(view === "destination" || view === "review" ? view :
    view === "include" || !canReturn ? "settings" : "overview");
  const [finding, choose] = useState<string>();
  const selected = state.review.length === 1 ? state.review[0] : state.review.find(row => findingKey(row) === finding);
  const [browse, setBrowse] = useState<Browse | null>(null);
  const [selection, change] = useState(() => {
    const current = selectionOf(state);
    return view === "include" ? { ...current, rules: selectTree(current.rules, capture, true) } : current;
  });
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const initialModel = useRef(modelIdentity(snapshot));
  const scope = state.project;
  const model = modelLabel(snapshot);
  const plugin = wb.pluginHost?.getPlugin(SEMANTIC_RECALL_PLUGIN_ID)?.enabled;
  const builtin = plugin && readHostSemanticSettings(wb.pluginHost).provider === "builtin";
  // Prefer independent local matching for E5. Existing grants keep their saved choice.
  const initialRetrieval = state.enabled || state.configured
    ? state.retrieval
    : plugin && !builtin ? "plugin" : currentEmbeddingChoice() === "keywords" ? "off" : "local";
  const [retrieval, setRetrieval] = useState<Retrieval>(initialRetrieval);
  const needsPlugin = retrieval === "plugin" && !plugin;
  const matchingHint = retrieval === "plugin" && builtin ? t("organizer.builtinPluginHint") : undefined;
  const reviewLabel = tf("organizer.review", { n: state.review.length });
  const project = activeProjectDisplayLabel(snapshot);
  const previous = useMemo(() => selectionOf(state), [state.folder, state.capture, state.rules]);
  const index = useMemo(() => folderIndex(snapshot, capture, selection, previous),
    [snapshot.vault_files, snapshot.source_dirs, capture, selection, previous]);
  const shared = { index, capture, project, selection, saving };
  const invalid = !selection.entire && ![...selection.rules.values()].some(Boolean);
  const changed = retrieval !== state.retrieval || !state.enabled || !equalSelection(selection, previous);
  const running = state.enabled && state.ready && state.progress && ["scan", "link", "extract"].includes(state.progress.phase);
  const overview = screen === "overview" && !browse;
  const retryDownload = overview && state.retrieval === "local" && state.progress?.model === "offline" && !state.retryable;
  const canRetry = (state.retryable || retryDownload) && state.enabled && state.ready && !state.busy;
  const settings = screen === "settings";
  const { needsModel, needsPermission } = organizerRequirements(snapshot);
  const requirement = needsPermission
    ? tf(needsModel ? "organizer.requirements" : "organizer.permissionRequired", {
        risky: t("onboarding.permConfirmRisky"), auto: t("onboarding.permAutonomous"),
      })
    : t("organizer.modelRequired");
  const title = {
    settings: t(state.enabled || state.configured ? "organizer.settings" : "organizer.start"),
    overview: browse?.topic || t(browse ? "organizer.linkList" : "organizer.title"),
    review: reviewLabel, confirm: t("organizer.confirm"), pause: t("organizer.pause"), destination: t("capture.location"),
  }[screen];
  function go(next: Screen) {
    setError("");
    if (next === "settings" && screen === "overview") {
      change(selectionOf(state));
      setRetrieval(initialRetrieval);
    }
    choose(undefined);
    setScreen(next);
  }
  function back() {
    if (screen === "review" && state.review.length > 1 && selected) choose(undefined);
    else if (browse?.detail !== undefined) setBrowse({ ...browse, detail: undefined });
    else if (browse?.topic) setBrowse({page: 0});
    else if (browse) setBrowse(null);
    else if (screen === "confirm" || screen === "pause") go("settings");
    else if (settings && (!canReturn || view === "include")) close();
    else go("overview");
  }
  async function submit(operation: () => Promise<unknown>, dismiss = true) {
    if (saving || scope !== captureScope(wb.SNAP) || scope !== organizerStore.getState().project ||
        initialModel.current !== modelIdentity(wb.SNAP)) return false;
    setSaving(true);
    setError("");
    try {
      await operation();
      if (dismiss) close();
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return false;
    } finally {
      setSaving(false);
    }
  }
  const retry = canRetry && <Button id="organizer-retry" disabled={saving}
    onClick={() => void submit(retryOrganizer)}>{t(retryDownload ? "organizer.retryDownload" : "organizer.retry")}</Button>;
  const apply = state.enabled && equalSelection(selection, previous) ? "organizer.saveMatching" : selection.entire ? "organizer.confirmAll" : state.enabled ? "organizer.authorizeChange" : "organizer.authorize";

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
      <DialogContent id="organizer-dialog" className="ks-org-dialog max-h-[calc(100vh-2rem)] grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-[546px]">
        <DialogHeader className="ks-org-row pr-8">
          {!overview && screen !== "destination" && (!settings || canReturn) &&
            <Button id="organizer-back" variant="ghost" size="icon-xs" aria-label={t("organizer.back")} disabled={saving}
              onClick={back}><Icon name="arrowLeft" /></Button>}
          <DialogTitle className="truncate" title={title}>{title}</DialogTitle>
          <DialogDescription className="truncate" title={project}>{project}</DialogDescription>
          {overview && <Button id="organizer-edit" variant="ghost" size="icon-sm" className="ml-auto"
            title={t("organizer.settings")} aria-label={t("organizer.settings")} onClick={() => go("settings")}>
            <Icon name="sliders" />
          </Button>}
        </DialogHeader>
        <div key={screen} className="ks-organizer-body">
          {(error || (state.error && screen !== "destination")) && <p role="alert">{error || state.error}</p>}
          {screen === "destination" && <DestinationPicker {...shared} enabled={state.enabled}
            files={new Set(snapshot.vault_files.map(f => f.rel_path))}
            submit={submit} close={close} editing={editing} setEditing={setEditing} clearError={() => setError("")} />}
          {settings && <>
            {state.reauthorize && <p role="status">{t("organizer.renewHint")}</p>}
            <ScopePicker {...shared} change={change} />
            <section className="ks-org-matching">
              <div className="ks-org-row justify-between flex-wrap">
                <label htmlFor="organizer-retrieval">{t("organizer.retrieval")}</label>
                <Select value={retrieval} disabled={saving} onValueChange={value => { if (value) setRetrieval(value); }}>
                  <SelectTrigger id="organizer-retrieval" className="w-fit">{t(`organizer.retrieval.${retrieval}`)}</SelectTrigger>
                  <SelectContent>{(["local", "plugin", "off"] as const).map(mode =>
                    <SelectItem key={mode} value={mode}>{t(`organizer.retrieval.${mode}`)}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {retrieval === "local" && <EmbeddingModelActions compact lang={wb.currentLang === "en" ? "en" : "zh"} />}
              {retrieval === "plugin" && <div className="ks-org-row justify-between">
                <p>{needsPlugin ? t("organizer.enablePlugin") : matchingHint ?? t("organizer.pluginHint")}</p>
                <Button variant="ghost" size="sm" onClick={() => { close(); openSettingsModalAtTab("plugins"); }}>
                  {t("organizer.pluginSettings")}<Icon name="arrowRight" />
                </Button>
              </div>}
            </section>
          </>}
          {screen === "confirm" && <>
            <div className="grid gap-2">
              <h3>{index.root.selected ? tf("organizer.approved", { n: fmt(index.root.selected) }) : t("organizer.onFirst")}</h3>
              {selection.entire ? <p>{t("organizer.all")} · {t("organizer.allHint")}</p> :
                <div className="ks-org-rules">{[...selection.rules].sort(([a],[b]) => a.localeCompare(b)).map(([path, yes]) =>
                  <div key={path} className="ks-org-row"><small>{t(yes ? "organizer.includes" : "organizer.excludes")}</small>{path}</div>)}</div>}
              {state.configured && <p>{tf("organizer.unchanged", { n: fmt(index.added) })}</p>}
            </div>
            <div className="ks-organizer-consent">
              {model && <span className="ks-capture-model"><Icon name="chip" />{model}</span>}
              <p>{t("organizer.disclosure")}</p>
              <p>{t("organizer.cost")}</p>
              <p>{matchingHint ?? t(`organizer.retrievalHint.${retrieval}`)}</p>
              {plugin && <p>{t(builtin ? "organizer.localVectorDisclosure" : "organizer.vectorDisclosure")}</p>}
            </div>
          </>}
          {screen === "pause" && <p>{tf("organizer.pauseHint", { folder: capture })}</p>}
          {overview && <>
            <div className="ks-org-row justify-between">
              <div className="ks-org-status flex-1" data-tone={tone}>
                {state.enabled && state.ready && state.progress ?
                  <Progress progress={state.progress} local={state.retrieval === "local"} /> : <h3>{label}</h3>}
              </div>
              {!!state.review.length && <Button id="organizer-review" size="sm" variant="ghost" onClick={() => go("review")}>
                {reviewLabel}<Icon name="chevronDown" className="-rotate-90" /></Button>}
            </div>
            {state.busy && state.progress?.phase !== "link" && <p className="truncate" title={state.busy}>{state.busy}</p>}
            {state.enabled && state.ready && !running && !state.progress?.links && !state.error &&
              <p>{t(state.progress?.total ? "organizer.noLinks" : "organizer.empty")}</p>}
          </>}
          {screen === "overview" && (browse || (!running && !!state.progress?.links)) &&
            <OrganizerLinks {...props} total={state.progress?.links ?? 0} browse={browse} navigate={setBrowse} />}
          {screen === "review" && <Reviews {...props} saving={saving} selected={selected} choose={choose}
            acknowledge={id => void submit(() => acknowledgeReview(id), state.review.length === 1)} />}
        </div>
        {settings && <DialogFooter className="ks-org-setup-footer flex-row flex-wrap items-center">
          {!state.ready && <small className="ks-org-requirement">
            <Icon name={needsModel ? "robot" : "shieldAlert"} />{requirement}
          </small>}
          {state.enabled && <Button id="organizer-pause" className="mr-auto" variant="ghost" disabled={saving}
            onClick={() => go("pause")}>{t("organizer.pause")}</Button>}
          <div className="ks-org-row ml-auto flex-wrap justify-end">
            {changed && <Button variant="ghost" onClick={back}>{t("modal.cancelBtn")}</Button>}
            {!state.ready ?
              <Button disabled={saving} onClick={() => { close(); openSettingsModalAtTab("byok"); }}>
                {t(needsModel ? "organizer.modelSettings" : "settings.agentPermissionLabel")}<Icon name="arrowRight" />
              </Button> :
              <Button id="organizer-next" disabled={saving || invalid || (changed && needsPlugin)} onClick={() => changed ? go("confirm") : close()}>
                {t(changed ? "organizer.next" : "organizer.doneBtn")}{changed && <Icon name="arrowRight" />}
              </Button>}
          </div>
        </DialogFooter>}
        {(screen === "confirm" || screen === "pause") && <DialogFooter className="flex-row flex-wrap">
          <Button variant="ghost" disabled={saving} onClick={back}>{t(screen === "pause" ? "modal.cancelBtn" : "organizer.adjust")}</Button>
          <Button id="organizer-apply" disabled={saving || (screen === "confirm" && (invalid || needsPlugin || !state.ready))}
            onClick={() => void submit(screen === "pause" ? pauseOrganizer : () => configureOrganizer(selection, retrieval))}>
            {t(saving ? "capture.saving" : screen === "pause" ? "organizer.pause" : apply)}
          </Button>
        </DialogFooter>}
        {(overview || screen === "review") && (canRetry || (overview && running)) && <DialogFooter className="flex-row flex-wrap">
          {running && <Button variant="ghost" className="mr-auto" onClick={() => go("pause")}>{t("organizer.pause")}</Button>}
          {retry || <Button onClick={close}>{t("organizer.backgroundContinue")}</Button>}
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}
