import { useStore } from "zustand";
import { Button } from "#components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "#components/ui/dialog";
import { extractionApproval } from "../agent/organizer.ts";
import { t } from "../core/i18n.ts";
import { useHudStore } from "./useHudStore.ts";

// A proposal is untrusted until the host validates it. Render text only.
function asText(value: unknown) {
  return typeof value === "string" ? value : "";
}

// Edges point back to the cause or evidence, unlike the canvas arrows.
function relationLabel(relation: unknown) {
  switch (relation) {
    case "causes": return t("organizer.reviewCause");
    case "supports": return t("organizer.reviewEvidence");
    case "depends_on": return t("legend.edge.depends_on");
    case "links": return t("legend.edge.links");
    default: return asText(relation);
  }
}

export function ManualApprovalDialog() {
  const current = useStore(extractionApproval, s => s.current);
  useHudStore(s => s.lang);
  if (!current) return null;
  const { path, proposal, decide } = current;
  const topics = new Map<string, Record<string, unknown>[]>();
  for (const node of Array.isArray(proposal.nodes) ? proposal.nodes : []) {
    if (!node || typeof node !== "object") continue;
    const topic = asText(node.topic);
    if (!topics.has(topic)) topics.set(topic, []);
    topics.get(topic)!.push(node);
  }
  const points = [...topics.values()].flat();
  const numbers = new Map(points.map((node, i) => [asText(node.key), i + 1]));
  return (
    <Dialog open onOpenChange={open => { if (!open) decide(false); }}>
      <DialogContent id="manual-extraction-approval" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("organizer.manualReviewTitle")}</DialogTitle>
          <DialogDescription>{t("organizer.manualReviewHint")}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[50vh] space-y-3 overflow-auto break-words text-sm">
          <p className="text-muted-foreground">{path}</p>
          {[...topics].map(([topic, nodes]) => (
            <div key={topic} className="space-y-2">
              <strong>{topic}</strong>
              {nodes.map((node, i) => (
                <div key={i} className="flex gap-2">
                  <span className="text-muted-foreground">#{numbers.get(asText(node.key))}</span>
                  <div className="min-w-0">
                    <p>{asText(node.content)}</p>
                    {Array.isArray(node.edges) && node.edges.map((edge, j) => {
                      const target = asText(edge?.target);
                      const number = numbers.get(target);
                      return <p className="text-muted-foreground text-xs" key={j}>
                        {number ? relationLabel(edge?.relation) : t("organizer.reviewCandidate")} #{number ?? target}
                      </p>;
                    })}
                  </div>
                </div>
              ))}
            </div>
          ))}
          {Array.isArray(proposal.corrections) && proposal.corrections.map((correction, i) => {
            const cause = asText(correction?.target), effect = asText(correction?.from);
            const label = correction?.decision === "withdraw" ? "organizer.causeWithdraw" :
              correction?.decision === "confirm" ? "organizer.causeKeep" : "organizer.causeUncertain";
            return <div key={i}>
              <strong>{t(label)} #{numbers.get(cause) ?? cause} → #{numbers.get(effect) ?? effect}</strong>
              <p>{asText(correction?.summary)}</p>
            </div>;
          })}
          {typeof proposal.review === "string" && proposal.review && <p>{proposal.review}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => decide(false)}>{t("organizer.skip")}</Button>
          <Button onClick={() => decide(true)}>{t("agent.confirmAllow")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
