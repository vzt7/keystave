import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { Icon } from "#components/icon";
import { getEffort, setEffort, type EffortOptions, type EffortScope } from "../../reasoningEffort.ts";
import { t, tf } from "../core/i18n.ts";
import { startEffortWave } from "./onboardingWave.ts";

type Props = { provider: string; model: string; baseUrl: string; options: EffortOptions };

// The inner quarter of each step locks to its center. The curve stays continuous
// through the midpoint and the pointer can reverse without first releasing.
function magneticPosition(position: number, last: number, width: number) {
  const step = Math.min(1, Math.max(0, position)) * last;
  const index = Math.round(step);
  const delta = step - index;
  const radius = Math.min(0.25, 18 * last / width);
  const u = Math.max(0, (Math.abs(delta) - radius) / (0.5 - radius));
  return { index, position: (index + Math.sign(delta) * 0.5 * u ** 1.65) / last, locked: u === 0 };
}

export function EffortRails(props: Props) {
  const [highlight, setHighlight] = useState<number | null>(null);
  const { levels } = props.options;
  return (
    <div className="ap-effort" role="group" aria-label={t("organizer.effort")}>
      <div className="ap-effort-heading" aria-hidden="true">
        {t("organizer.effort")}
        <div className="ap-effort-axis">
          {levels.map((level, i) => (
            <span key={level} style={{ left: `${100 * i / (levels.length - 1)}%` }} data-highlight={highlight === i}>
              {t(`effort.${level}`)}
            </span>
          ))}
        </div>
      </div>
      <EffortRail {...props} scope="chat" highlight={setHighlight} />
      <EffortRail {...props} scope="extract" highlight={setHighlight} />
    </div>
  );
}

function EffortRail({ provider, model, baseUrl, options, scope, highlight }: Props & {
  scope: EffortScope;
  highlight: (index: number | null) => void;
}) {
  const chat = scope === "chat";
  const { levels, defaultLevel, extractDefault } = options;
  const saved = getEffort(provider, model, scope, baseUrl);
  const current = saved ?? (chat ? defaultLevel : extractDefault ?? defaultLevel);
  const last = levels.length - 1;
  const [preview, setPreview] = useState<ReturnType<typeof magneticPosition> | null>(null);
  const index = preview?.index ?? levels.indexOf(current);
  const position = preview?.position ?? index / last;
  const level = t(`effort.${levels[index]}`);
  const label = t(chat ? "effort.chatLabel" : "effort.extractLabel");
  const reset = t(chat ? "effort.resetChat" : "effort.resetExtract");
  const wave = useRef<HTMLCanvasElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const knob = useRef<HTMLSpanElement>(null);
  const drag = useRef<{ id: number; offset: number; anchor: number | null; moved: boolean; start: number } | null>(null);
  const filled = position > 0;
  useEffect(() => {
    if (filled && wave.current) return startEffortWave(wave.current, chat ? 0 : 2.1);
  }, [chat, filled]);

  function cancel() {
    if (!drag.current) return;
    drag.current = null;
    document.body.classList.remove("ks-effort-dragging");
    highlight(null);
    setPreview(null);
  }

  useEffect(() => {
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      if (drag.current) document.body.classList.remove("ks-effort-dragging");
    };
  }, []);

  function settle() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    knob.current?.animate?.([
      { transform: "scale(1)" }, { transform: "scale(.93,1.085)" },
      { transform: "scale(1.045,.983)" }, { transform: "scale(1)" },
    ], { duration: 175, easing: "ease-out" });
  }

  function move(e: PointerEvent<HTMLInputElement>) {
    const active = drag.current;
    if (!active || active.id !== e.pointerId) return;
    const box = rail.current!.getBoundingClientRect();
    if (!box.width) return;
    active.moved ||= Math.abs(e.clientX - active.start) > 2;
    const raw = (e.clientX - box.left - active.offset) / box.width;
    const next = magneticPosition(raw, last, box.width);
    if (!active.moved) {
      next.position = next.index / last;
      next.locked = true;
    }
    if (next.locked && active.anchor !== next.index) {
      settle();
      active.anchor = next.index;
    } else if (!next.locked && Math.abs(raw * last - next.index) > 0.33) {
      active.anchor = null;
    }
    highlight(next.index);
    setPreview(next);
    return next;
  }

  return (
    <div className="ap-effort-row" data-scope={scope} data-max={position === 1}
      data-dragging={!!preview} data-locked={preview?.locked ?? true}
      style={{ "--effort-position": position } as CSSProperties}>
      <div className="ap-effort-label" title={chat ? label : t("organizer.sharedEffort")}>
        <Icon name={chat ? "chat" : "extractNodes"} />
        {t(`effort.${scope}`)}
        <button type="button" aria-label={reset} title={reset} disabled={saved === null}
          onClick={() => setEffort(provider, model, scope, null, baseUrl)}><Icon name="undo" /></button>
      </div>
      <div className="ap-effort-slider">
        <div className="ap-effort-track" aria-hidden="true">
          <canvas ref={wave} />
          <div className="ap-effort-travel" />
        </div>
        <div className="ap-effort-axis" ref={rail} aria-hidden="true">
          {levels.map((key, i) => <i key={key} hidden={i / last <= position} style={{ left: `${100 * i / last}%` }} />)}
          <div className="ap-effort-travel"><span ref={knob} /></div>
        </div>
        <input type="range" min={0} max={last} step={1} value={index} aria-label={label}
          aria-valuetext={saved === null && !preview ? tf("effort.implicit", { level }) : level}
          onChange={e => {
            if (drag.current) return;
            setEffort(provider, model, scope, levels[e.currentTarget.valueAsNumber], baseUrl);
            settle();
          }}
          onPointerDown={e => {
            if (e.button !== 0 || drag.current || e.isPrimary === false) return;
            e.preventDefault();
            const input = e.currentTarget;
            input.focus({ preventScroll: true });
            input.setPointerCapture(e.pointerId);
            const rect = knob.current!.getBoundingClientRect();
            const dx = e.clientX - rect.left - rect.width / 2;
            const offset = Math.abs(dx) <= rect.width / 2 ? dx : 0;
            drag.current = { id: e.pointerId, offset, start: e.clientX, moved: false, anchor: index };
            document.body.classList.add("ks-effort-dragging");
            move(e);
          }}
          onPointerMove={move}
          onPointerUp={e => {
            if (drag.current?.id !== e.pointerId) return;
            const next = move(e);
            if (next && (drag.current.moved || next.index !== levels.indexOf(current))) {
              setEffort(provider, model, scope, levels[next.index], baseUrl);
              if (!next.locked) settle();
            }
            cancel();
          }}
          onPointerCancel={cancel}
          onLostPointerCapture={cancel}
          onKeyDown={e => {
            if (e.key !== "Escape" || !drag.current) return;
            e.preventDefault();
            e.stopPropagation();
            cancel();
          }}
        />
      </div>
    </div>
  );
}
