import { useEffect, useMemo, useState } from "react";
import { Icon } from "#components/icon";
import { Button } from "#components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger } from "#components/ui/select";
import { readOrganizerLinks, type LinkRow } from "../agent/organizer.ts";
import { showChat } from "../agent/captureStore.ts";
import { syncCanvasSelectionState } from "../canvas/selection.ts";
import { revealOnCanvas } from "../canvasView/reveal.ts";
import { hooks } from "../core/hooks.ts";
import { t, tf } from "../core/i18n.ts";
import type { RuntimeSnapshot } from "../core/types.ts";
import { setStageMode } from "../drawer/rightDrawer.ts";
import { fmt } from "./OrganizerFolders.tsx";

export type Browse = { topic?: string; page: number; detail?: number };
const pageSize = 5;
const count = (n: number) => tf("organizer.count", { n: fmt(n) });
type Endpoint = { id: string; path: string; text: string };
type Pair = { a: Endpoint; b: Endpoint; topic: string; relation: string };

function resolveLinks(snapshot: RuntimeSnapshot, rows: LinkRow[]) {
  const files = new Set(snapshot.vault_files.map(f => f.rel_path));
  const nodes = new Map<string, Endpoint>();
  for (const node of snapshot.scene.nodes) {
    if (node.branch_id !== "main") continue;
    const path = node.sources?.map(s => s.split("#L", 1)[0]).find(p => files.has(p)) ?? "cases/" + node.case_id + ".md";
    nodes.set(node.node_id, { id: node.node_id, path: files.has(path) ? path : "", text: node.content });
  }
  const pairs: Pair[] = [];
  const groups = new Map<string, Pair[]>();
  for (const row of rows) {
    const a = nodes.get(row.from), b = nodes.get(row.to);
    if (!a || !b) continue;
    const folder = a.path.split("/");
    const topic = row.topic || (folder.length > 2 && folder[1]) || t("organizer.other");
    const pair = { a, b, topic, relation: row.relation };
    pairs.push(pair);
    if (!groups.has(topic)) groups.set(topic, []);
    groups.get(topic)!.push(pair);
  }
  return { pairs, groups };
}

export function Pager({ index, length, go, pages, disabled }: {
  index: number; length: number; go: (n: number) => void; pages?: boolean; disabled?: boolean;
}) {
  return <div className="ks-org-row ks-org-pager">
    <Button size="icon-xs" variant="ghost" className="ks-org-prev" disabled={disabled || !index}
      aria-label={t(pages ? "organizer.prevPage" : "organizer.prev")} onClick={() => go(index - 1)}>
      <Icon name="chevronDown" className="rotate-90" />
    </Button>
    <small>{index + 1} / {length}</small>
    <Button size="icon-xs" variant="ghost" className="ks-org-next" disabled={disabled || index >= length - 1}
      aria-label={t(pages ? "organizer.nextPage" : "organizer.nextItem")} onClick={() => go(index + 1)}>
      <Icon name="chevronDown" className="-rotate-90" />
    </Button>
  </div>;
}

export function OrganizerLinks({ snapshot, total, close, openSource, browse, navigate }: {
  snapshot: RuntimeSnapshot; total: number; close: () => void; openSource: (path: string) => void;
  browse: Browse | null; navigate: (next: Browse) => void;
}) {
  const [rows, setRows] = useState<LinkRow[]>();
  const [error, setError] = useState("");
  const [recent, setRecent] = useState(0);
  useEffect(() => {
    let live = true;
    void readOrganizerLinks().then(result => {
      if (live) { setRows(result); setError(""); }
    }, reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [total, snapshot.revisions?.scene]);
  const { pairs, groups } = useMemo(() => resolveLinks(snapshot, rows ?? []), [snapshot, rows]);
  if (error) return <p role="alert">{error}</p>;
  if (!rows) return <p>{t("organizer.loading")}</p>;
  if (!pairs.length) return <p>{t("organizer.unavailable")}</p>;

  if (browse && !browse.topic) return <>
    <div className="ks-org-row justify-between"><h3>{t("organizer.topics")}</h3><small>{count(pairs.length)}</small></div>
    <div className="ks-org-list">
      {[...groups].sort((a,b) => b[1].length - a[1].length).map(([topic, items]) =>
        <button type="button" className="ks-org-topic" key={topic} onClick={() => navigate({ topic, page: 0 })}>
          <span><strong>{topic}</strong><small>{items[0].a.text}</small></span>
          <small>{count(items.length)}</small><Icon name="chevronDown" className="-rotate-90" />
        </button>)}
    </div>
  </>;

  const items = browse?.topic ? groups.get(browse.topic) : pairs.slice(0, 3);
  if (!items?.length) return <p>{t("organizer.unavailable")}</p>;
  const pages = Math.ceil(items.length / pageSize);
  if (browse && browse.detail === undefined) {
    const page = Math.min(browse.page, pages - 1);
    const start = page * pageSize;
    const jump = (n: number) => navigate({ ...browse, page: n });
    return <>
      <div className="ks-org-row justify-between"><h3>{count(items.length)}</h3>
        <small>{tf("organizer.range", { start: start + 1, end: Math.min(items.length, start + pageSize) })}</small>
      </div>
      <div className="ks-org-list">
        {items.slice(start, start + pageSize).map(({ a, b }, i) =>
          <button type="button" className="ks-org-link-row" key={a.id + "/" + b.id}
            onClick={() => navigate({ ...browse, detail: start + i })}>
            <span><strong>{a.text}</strong><small>{b.text}</small></span>
            <Icon name="chevronDown" className="-rotate-90" />
          </button>)}
      </div>
      {pages > 1 && <div className="ks-org-row justify-between">
        <Select value={page} onValueChange={n => { if (n !== null) jump(n); }}>
          <SelectTrigger id="organizer-page" aria-label={t("organizer.pagination")}>{tf("organizer.page", { n: page + 1 })}</SelectTrigger>
          <SelectContent>{Array.from({length: pages}, (_, i) =>
            <SelectItem key={i} value={i}>{tf("organizer.page", { n: i + 1 })}</SelectItem>)}</SelectContent>
        </Select>
        <Pager index={page} length={pages} go={jump} pages />
      </div>}
    </>;
  }
  const index = Math.min(browse?.detail ?? recent, items.length - 1);
  const { a, b, relation } = items[index];
  const ids = [a.id, b.id];
  const pager = <Pager index={index} length={items.length} go={n => {
    if (browse) navigate({ ...browse, page: Math.floor(n / pageSize), detail: n });
    else setRecent(n);
  }} />;
  function source(point: Endpoint) {
    return <button type="button" className="ks-org-source" disabled={!point.path} title={point.path}
      onClick={() => { close(); openSource(point.path); }}>
      <Icon name="sourceNote" />
      <span className="grid min-w-0 gap-1">
        <strong>{point.text}</strong>
        <small>{point.path.replace(/^sources\//, "")}</small>
      </span>
    </button>;
  }
  return <>
    <section className="ks-org-preview">
      <div className="ks-org-row justify-between">
        <h3>{t(browse ? "organizer.linkDetail" : "organizer.recent")}</h3>{!browse && items.length > 1 && pager}
      </div>
      {source(a)}
      <small className="ks-org-relation"><Icon name="chevronDown" />{t("legend.edge." + relation)}</small>
      {source(b)}
    </section>
    <div className="ks-org-row ks-org-actions">
      {browse ? pager :
        <button type="button" id="organizer-links" className="ks-org-row" onClick={() => navigate({page: 0})}>
          {tf("organizer.allLinks", { n: fmt(pairs.length) })}<Icon name="chevronDown" className="-rotate-90" />
        </button>}
      <div className="ks-org-row ml-auto">
        <Button id="organizer-chat" variant="ghost" onClick={() => {
          close(); showChat(); hooks.discussNodesWithAgent(ids);
        }}><Icon name="chat" />{t("organizer.chat")}</Button>
        <Button id="organizer-canvas" onClick={() => {
          close(); setStageMode("canvas");
          syncCanvasSelectionState({ selectedNodeIds: ids, pinnedDetailNodeIds: [], focusedNodeId: a.id });
          revealOnCanvas({kind: "node", nodeId: a.id, branchId: "main"}, { frameNodeIds: ids, motionEnergy: 0.85 });
        }}>{t("capture.openCanvas")}<Icon name="arrowRight" /></Button>
      </div>
    </div>
  </>;
}
