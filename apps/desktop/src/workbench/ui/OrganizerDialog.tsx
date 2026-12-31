import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { Select, SelectContent, SelectGroup, SelectGroupLabel, SelectItem, SelectTrigger } from "#components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "#components/ui/tabs";
import { ExtractionProgress } from "./ExtractionProgress.tsx";
import type { organizerBadge } from "./OrganizerStatus.tsx";
import { ManualExtraction } from "./ManualExtraction.tsx";
import { Button } from "#components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "#components/ui/dialog";
import { destinationOf, equalSelection, folderIndex, selectionOf, selectTree } from "../agent/organizerFolders.ts";
import { DestinationPicker, fmt, notes, ScopePicker } from "./OrganizerFolders.tsx";
import { OrganizerLinks, Pager, type Browse } from "./OrganizerLinks.tsx";
import { SEMANTIC_RECALL_PLUGIN_ID } from "../../plugins/semanticRecallPlugin.ts";
import { effortOptions, effortStore, getEffort, setEffort } from "../../reasoningEffort.ts";
import { EmbeddingModelActions } from "./EmbeddingModelActions.tsx";
import { currentEmbeddingChoice } from "../agent/embeddingSetup.ts";
import { captureScope, modelIdentity } from "../agent/captureStore.ts";
import { acknowledgeReview, canRunExtraction, configureOrganizer, enqueueManual, organizerRequirements, pauseOrganizer, organizerStore, readReviewPage, readReviewPassages, resolveCause, retryOrganizer, type CauseDecision, type Retrieval } from "../agent/organizer.ts";
import { navigateForAgent } from "../agent/agentFeedActions.ts";
import { t, tf } from "../core/i18n.ts";
import { hooks } from "../core/hooks.ts";
import { readHostSemanticSettings } from "../core/semanticSourceConsent.ts";
import { wb } from "../core/state.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { activeProjectDisplayLabel } from "../editor/createDocModel.ts";
import { openSettingsModalAtTab } from "../settings/settingsModal.ts";

function modelLabel(snapshot: RuntimeSnapshot) {
  const cfg = snapshot.byok?.effective_config;
  if (!cfg?.model) return "";
  let host = cfg.provider;
  try { host = new URL(cfg.base_url).host || host; } catch { /* Show the provider name only. */ }
  return cfg.model + " (" + host + ")";
}

function ExtractionEffort({ provider, model, baseUrl, disabled }: { provider: string; model: string; baseUrl: string; disabled: boolean }) {
  useStore(effortStore);
  const level = getEffort(provider, model, "extract", baseUrl);
  const options = effortOptions(provider, model, baseUrl);
  if (!options) return null;
  return (
    <Select value={level} disabled={disabled} onValueChange={next => setEffort(provider, model, "extract", next, baseUrl)}>
      <SelectTrigger id="organizer-effort" className="ml-auto w-fit" aria-label={t("organizer.effort")}>
        <span className="mr-2 text-muted-foreground">{t("organizer.effort")}</span>
        {t(`effort.${level ?? "default"}`)}
      </SelectTrigger>
      <SelectContent align="end">
        <SelectGroup>
          <SelectGroupLabel>{t("organizer.sharedEffort")}</SelectGroupLabel>
          {[null, ...options.levels].map(value =>
            <SelectItem key={value ?? "default"} value={value}>{t(`effort.${value ?? "default"}`)}</SelectItem>)}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

interface Props {
  view?: "destination" | "include" | "review";
  initialPaths?: string[];
  state: ReturnType<typeof organizerStore.getState>;
  snapshot: RuntimeSnapshot;
  badge: ReturnType<typeof organizerBadge>;
  close: () => void;
  openSource: (path: string) => void;
}

type Finding = Props["state"]["review"][number];
const findingKey = (item: Finding) => item.cause
  ? JSON.stringify([item.cause.id, item.effect?.id, item.via?.id])
  : item.id ?? JSON.stringify([item.path, item.reason]);

type Decide = (id: string, decision: CauseDecision, confirmed?: boolean) => void;

function ReviewSources({ item, page, files, saving, open, resolve, later }: {
  item: Finding; page: number; files: Set<string>; saving: boolean; open: (citation: string) => void;
  resolve: Decide; later: () => void;
}) {
  const { id, reason, cause, effect, via } = item;
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof readReviewPassages>> | null>();
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (saving) return;
    let live = true;
    void readReviewPassages(reason, id, page).then(data => {
      if (live) setDetail(data);
    }).catch(() => { if (live) setDetail(null); });
    return () => { live = false; };
  }, [reason, id, page, saving]);
  const changes = new Set(detail?.changes);
  const points = [cause, via, effect];
  const observations = new Set(points.map(p => p?.sources[0]));
  // A signed statement may have moved separately from its observation.
  const sources = new Set([...changes, ...points.flatMap(p => p?.sources ?? []), ...Object.keys(detail?.quotes ?? {})]);
  const disputedJoin = !!via && changes.size > 0;
  function accept() {
    if (!id || !detail?.complete || disputedJoin) return;
    if (changes.size && !confirm) setConfirm(true);
    else if (confirm) resolve(id, "keep", true);
    else resolve(id, via ? "connect" : "keep");
  }
  return <>
    {[...sources].map(citation => (
      <div key={citation} className="grid min-w-0 gap-1">
        <button type="button" className="ks-review-source" title={citation}
          disabled={saving || !files.has(citation.replace(/#L\d+(?:-L\d+)?$/, ""))}
          onClick={() => open(citation)}>
          <Icon name="sourceNote" /><span>{t(changes.has(citation) ? "organizer.change" : observations.has(citation) ? "organizer.source" : "organizer.report")}</span>
          <span className="truncate">{citation}</span>
        </button>
        {detail?.quotes[citation] && <p className="select-text whitespace-pre-wrap break-words">{detail.quotes[citation]}</p>}
      </div>
    ))}
    {!id && <p className="text-muted-foreground">{t(item.unavailable === "busy" ? "organizer.reviewBusy" : "organizer.reviewUnverified")}</p>}
    {detail !== undefined && !detail?.complete && !disputedJoin && (
      <p role="status">{t(changes.size ? "organizer.disputedEvidence" : "organizer.incomplete")}</p>
    )}
    {disputedJoin && <p role="status">{t("organizer.disputedJoin")}</p>}
    {confirm && <p role="status">{t("organizer.overrideWarning")}</p>}
    <div className="flex flex-wrap items-center gap-2 pt-2">
      <Button size="sm" variant="ghost" disabled={saving} onClick={later}>{t("organizer.causeLater")}</Button>
      {id && <>
        <Button size="sm" variant="outline" className="ml-auto" disabled={saving}
          onClick={() => resolve(id, via ? "reject" : "withdraw")}>{t(via ? "organizer.connectReject" : "organizer.causeWithdraw")}</Button>
        <Button size="sm" variant="outline" disabled={saving || !detail?.complete || disputedJoin}
          onClick={accept}>{t(via ? "organizer.connectAccept" : confirm ? "organizer.override" : "organizer.causeKeep")}</Button>
      </>}
    </div>
  </>;
}

function Reviews({ state, snapshot, close, openSource, saving, acknowledge, resolve, later, selected, choose, navigate }: Pick<Props, "state" | "snapshot" | "close" | "openSource"> & {
  saving: boolean;
  acknowledge: (id: string) => void;
  resolve: Decide;
  later: () => void;
  selected?: Finding;
  choose: (key: string) => void;
  navigate: (page: number) => void;
}) {
  const scope = state.project;
  const files = useMemo(() => new Set(snapshot.vault_files.map(f => f.rel_path)), [snapshot.vault_files]);
  if (!selected) return <>
    <div className="ks-org-list" key={state.review_page}>
      {state.review.map((row, i) =>
        <button type="button" key={row.id ?? i} className="ks-review-row" title={row.path} disabled={saving}
          onClick={() => choose(findingKey(row))}>
          <span>
            <strong>{row.cause && row.effect ? `${row.cause.content} → ${row.effect.content}` : row.reason}</strong>
            <small>{row.cause && row.effect
              ? [...new Set([row.cause.sources[0], row.effect.sources[0]].filter(Boolean))].join(" → ") || row.path
              : row.path}</small>
          </span>
          <Icon name="chevronDown" className="-rotate-90" />
        </button>)}
    </div>
    {state.review_pages !== undefined && state.review_pages > 1 && (
      <Pager pages disabled={saving} index={state.review_page ?? 0} length={state.review_pages} go={navigate} />
    )}
  </>;
  const { path, reason, id, cause, effect, via, evidence } = selected;
  if (cause && effect) {
    const endpoint = (point: typeof cause, label: string) => (
      <div className="grid min-w-0 gap-1">
        <small>{label}</small>
        <strong className="select-text">{point.content}</strong>
      </div>
    );
    return (
      <section className="ks-review-item">
        <p>{t(via ? "organizer.connectPending" : "organizer.causePending")}</p>
        {endpoint(cause, t("organizer.reviewCause"))}
        {endpoint(effect, t("organizer.reviewEffect"))}
        {via && endpoint(via, t("organizer.connectVia"))}
        {evidence && <div className="grid gap-1">
          <small>{t("organizer.causeEvidence")}</small>
          <p className="whitespace-pre-wrap select-text">{evidence}</p>
        </div>}
        <ReviewSources key={JSON.stringify([scope, state.review_page, snapshot.revisions?.files, id, reason, via?.id, cause.sources, effect.sources])}
          item={selected} page={state.review_page ?? 0} files={files} saving={saving} resolve={resolve} later={later}
          open={citation => { close(); openSource(citation); }} />
      </section>
    );
  }
  // Derive review destinations from the actual graph. Model-written review
  // text must never supply navigation instructions or composer text.
  const available = files.has(path);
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
      {id && <small>{t("organizer.reviewHint")}</small>}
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
  const { state, snapshot, close, badge, view } = props;
  const capture = destinationOf(state);
  const reviews = state.review_total ?? state.review.length;
  const canReturn = state.enabled || state.manual > 0 || reviews > 0 || !!state.progress?.extracted || state.retryable;
  const [screen, setScreen] = useState<Screen>(view === "destination" || view === "review" ? view :
    view === "include" || !canReturn ? "settings" : "overview");
  const [finding, choose] = useState<string>();
  const selected = reviews === 1 ? state.review[0] : state.review.find(row => findingKey(row) === finding);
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
  const reviewLabel = tf("organizer.review", { n: reviews });
  const project = activeProjectDisplayLabel(snapshot);
  const previous = useMemo(() => selectionOf(state), [state.folder, state.capture, state.rules]);
  const index = useMemo(() => folderIndex(snapshot, capture, selection, previous),
    [snapshot.vault_files, snapshot.source_dirs, capture, selection, previous]);
  const shared = { index, capture, project, selection, saving };
  const invalid = !selection.entire && ![...selection.rules.values()].some(Boolean);
  const changed = retrieval !== state.retrieval || !state.enabled || !equalSelection(selection, previous);
  const runnable = canRunExtraction(state);
  const running = runnable && state.progress && ["scan", "link", "extract"].includes(state.progress.phase);
  const [manual, setManual] = useState(props.initialPaths);
  const showModes = (screen === "overview" && !browse) || (screen === "settings" && !canReturn && view !== "include");
  const manualView = showModes && !!manual;
  const overview = screen === "overview" && !browse && !manualView;
  const trayHint = t(snapshot.system_tray?.close_to_tray_enabled === false ? "organizer.closeQuits" :
    snapshot.agent_permission === "confirm_writes" ? "organizer.keepOpen" : "organizer.tray");
  const retryDownload = overview && state.retrieval === "local" && state.progress?.model === "offline" && !state.retryable;
  const canRetry = !state.busy && (retryDownload ? runnable : state.retryable && (runnable || state.manualReady));
  const settings = screen === "settings" && !manualView;
  const { needsModel, needsPermission } = organizerRequirements(snapshot);
  const config = snapshot.byok?.effective_config;
  const requirement = needsPermission
    ? tf(needsModel ? "organizer.requirements" : "organizer.permissionRequired", {
        risky: t("onboarding.permConfirmRisky"), auto: t("onboarding.permAutonomous"),
      })
    : t("organizer.modelRequired");
  const title = showModes ? t("organizer.extraction") : {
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
    if (screen === "review" && reviews > 1 && selected) choose(undefined);
    else if (browse?.detail !== undefined) setBrowse({ ...browse, detail: undefined });
    else if (browse?.topic) setBrowse({page: 0});
    else if (browse) setBrowse(null);
    else if (screen === "confirm" || screen === "pause") go("settings");
    else if (settings && (!canReturn || view === "include")) close();
    else go("overview");
  }
  function current() {
    return !saving && scope === captureScope(wb.SNAP) && scope === organizerStore.getState().project &&
      initialModel.current === modelIdentity(wb.SNAP);
  }
  async function submit(operation: () => Promise<unknown>, dismiss = true) {
    if (!current()) return false;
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
  async function enqueue(paths: string[]) {
    if (await submit(() => enqueueManual(paths), false)) {
      setManual(undefined);
      go("overview");
    }
  }
  const retry = canRetry && <Button id="organizer-retry" disabled={saving}
    onClick={() => void submit(retryOrganizer)}>{t(retryDownload ? "organizer.retryDownload" : "organizer.retry")}</Button>;
  const apply = state.enabled && equalSelection(selection, previous) ? "organizer.saveMatching" : selection.entire ? "organizer.confirmAll" : state.enabled ? "organizer.authorizeChange" : "organizer.authorize";

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) close(); }}>
      <DialogContent id="organizer-dialog" className="ks-org-dialog max-h-[calc(100vh-2rem)] grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-[546px]">
        <DialogHeader className="ks-org-row pr-8">
          {!manualView && !overview && screen !== "destination" && (!settings || canReturn) &&
            <Button id="organizer-back" variant="ghost" size="icon-xs" aria-label={t("organizer.back")} disabled={saving}
              onClick={back}><Icon name="arrowLeft" /></Button>}
          <DialogTitle className="truncate" title={title}>{title}</DialogTitle>
          <DialogDescription className="truncate" title={project}>{project}</DialogDescription>
          {overview && state.enabled && <Button id="organizer-edit" variant="ghost" size="icon-sm" className="ml-auto"
            title={t("organizer.settings")} aria-label={t("organizer.settings")} onClick={() => go("settings")}>
            <Icon name="sliders" />
          </Button>}
        </DialogHeader>
        <div key={screen} className="ks-organizer-body">
          {(overview || (manualView && runnable)) && <ExtractionProgress state={state} badge={badge} />}
          {showModes && <Tabs className="flex-row flex-wrap items-center justify-between" value={manualView ? "manual" : "auto"}
            onValueChange={value => { setError(""); setManual(value === "manual" ? [] : undefined); }}>
            <TabsList className="gap-0 p-0.5" aria-label={t("organizer.extraction")}>
              <TabsTrigger id="extraction-auto" disabled={saving} value="auto">{t("organizer.title")}</TabsTrigger>
              <TabsTrigger id="extraction-manual" disabled={saving} value="manual">{t("organizer.manual")}</TabsTrigger>
            </TabsList>
            {overview && !!reviews && <Button id="organizer-review" size="sm" variant="ghost" onClick={() => go("review")}>
              {reviewLabel}<Icon name="chevronDown" className="-rotate-90" /></Button>}
            {!needsModel && config?.provider && <ExtractionEffort provider={config.provider} model={config.model} baseUrl={config.base_url} disabled={saving} />}
          </Tabs>}
          {overview && !state.enabled && <div className="ks-org-row justify-between">
            <small>{t("organizer.off")}</small>
            <Button id="organizer-edit" variant="outline" size="sm" onClick={() => go("settings")}>
              {t("organizer.start")}
            </Button>
          </div>}
          {manualView && <ManualExtraction snapshot={snapshot} project={project} model={model} initialPaths={manual}
            saving={saving} enqueue={enqueue} current={current}
            automatic={state.enabled ? previous : undefined} />}
          {(error || (state.error && screen !== "destination")) && <p role="alert">{error || state.error}</p>}
          {screen === "destination" && <DestinationPicker {...shared} enabled={state.enabled}
            files={new Set(snapshot.vault_files.map(f => f.rel_path))}
            submit={submit} close={close} editing={editing} setEditing={setEditing} clearError={() => setError("")} />}
          {settings && <>
            <p>{t("organizer.benefit")}</p>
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
              <h3>{index.root.selected ? tf("organizer.approved", { notes: notes(index.root.selected) }) : t("organizer.onFirst")}</h3>
              {selection.entire ? <p>{t("organizer.allHint")}</p> :
                <div className="ks-org-rules">{[...selection.rules].sort(([a],[b]) => a.localeCompare(b)).map(([path, yes]) =>
                  <div key={path} className="ks-org-row"><small>{t(yes ? "organizer.includes" : "organizer.excludes")}</small>{path}</div>)}</div>}
              {state.configured && <p>{tf("organizer.unchanged", { n: fmt(index.added) })}</p>}
            </div>
            <div className="ks-organizer-consent">
              {model && <span className="ks-capture-model"><Icon name="chip" />{model}</span>}
              <p>{t("organizer.disclosure")}</p>
              <p>{trayHint}</p>
              <p>{t("organizer.cost")}</p>
              <p>{matchingHint ?? t(`organizer.retrievalHint.${retrieval}`)}</p>
              {plugin && <p>{t(builtin ? "organizer.localVectorDisclosure" : "organizer.vectorDisclosure")}</p>}
            </div>
          </>}
          {screen === "pause" && <p>{tf("organizer.pauseHint", { folder: capture })}</p>}
          {!manualView && screen === "overview" && (browse || (!running && !!state.progress?.links)) &&
            <OrganizerLinks {...props} total={state.progress?.links ?? 0} browse={browse} navigate={setBrowse} />}
          {screen === "review" && <Reviews {...props} saving={saving} selected={selected} choose={choose} later={back}
            navigate={page => void submit(() => readReviewPage(page), false)}
            resolve={(id, decision, confirmed) => void submit(() => confirmed ? resolveCause(id, decision, true) : resolveCause(id, decision), reviews === 1)}
            acknowledge={id => void submit(() => acknowledgeReview(id), reviews === 1)} />}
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
          {running && state.enabled && <Button variant="ghost" className="mr-auto" onClick={() => go("pause")}>{t("organizer.pause")}</Button>}
          {retry || <Button title={trayHint} onClick={close}>{t(snapshot.agent_permission === "confirm_writes"
            ? "organizer.close" : "organizer.backgroundContinue")}</Button>}
        </DialogFooter>}
      </DialogContent>
    </Dialog>
  );
}
