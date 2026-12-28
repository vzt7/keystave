import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { Icon } from "#components/icon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "#components/ui/dropdown-menu";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "#components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "#components/ui/select";
import { effortStore } from "../../reasoningEffort.ts";
import { t, tf } from "../core/i18n.ts";
import { isImeKey } from "../core/keyboard.ts";
import { formatContextWindow, type ByokModelOption } from "../settings/byokModel.ts";
import {
  emptyFilter, filterModels, HOME_ROWS, modelCandidates, modelFamily, openAddModels, PAGE_ROWS,
  type ModelBrowser, type ModelFilter,
} from "../settings/byokModelBrowser.ts";
import { removeByokModel, selectByokActiveModel } from "../settings/byokSettings.ts";
import { byokSettingsStore } from "../settings/byokSettingsStore.ts";
import { resolveModelProviderBrand } from "../settings/modelProviderBrand.ts";
import { ModelProviderLogo } from "./AgentBrandLogo.tsx";

interface ChoiceProps {
  id?: string;
  label: string;
  value: string;
  items: readonly (readonly [string, string])[];
  onChange: (value: string) => void;
  quiet?: boolean;
}

export function ByokSelect({ id, label, value, items, onChange, quiet }: ChoiceProps) {
  return (
    <Select value={value} onValueChange={next => { if (next !== null) onChange(next); }}>
      <SelectTrigger id={id} aria-label={label} className={quiet ? "ks-byok-quiet-select" : undefined}>
        <SelectValue>{items.find(([key]) => key === value)?.[1] ?? value}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {items.map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

export function ByokSwitch({ label, checked, onClick, id, disabled }: {
  label: string; checked: boolean; onClick: () => void; id?: string; disabled?: boolean;
}) {
  return (
    <button type="button" id={id} role="switch" aria-checked={checked} disabled={disabled}
      className={"ks-byok-enable-toggle-btn" + (checked ? " is-enabled" : "")} onClick={onClick}>
      {label}
      <span className="ks-byok-switch-track" aria-hidden="true"><span className="ks-byok-switch-thumb" /></span>
    </button>
  );
}

function FilterMenu({ filter, families, adding, update }: {
  filter: ModelFilter; families: string[]; adding: boolean; update: (patch: Partial<ModelFilter>) => void;
}) {
  const count = Number(!!filter.family) + Number(filter.hideAdded) + Number(filter.adjustable);
  return (
    <Popover>
      <PopoverTrigger className="ks-byok-action ks-byok-filter" aria-label={t("settings.byokFilter")} data-active={count > 0}>
        <Icon name="filterSettings" /><span>{t("settings.byokFilter")}</span>{count > 0 && count}
      </PopoverTrigger>
      <PopoverContent align="end" className="ks-byok-filter-panel" aria-label={t("settings.byokFilter")}>
        <div className="ks-byok-line">
          <span>{t("settings.byokFamily")}</span>
          <ByokSelect quiet label={t("settings.byokFamily")} value={filter.family}
            items={[["", t("settings.byokFamilyAll")], ...families.map(f => [f, f] as const)]}
            onChange={family => update({ family })} />
        </div>
        <ByokSwitch label={t("settings.byokAdjustable")} checked={filter.adjustable}
          onClick={() => update({ adjustable: !filter.adjustable })} />
        {adding && <ByokSwitch label={t("settings.byokHideAdded")} checked={filter.hideAdded}
          onClick={() => update({ hideAdded: !filter.hideAdded })} />}
        <div className="ks-byok-line">
          <button type="button" className="ks-byok-action"
            onClick={() => update({ family: "", adjustable: false, hideAdded: false })}>{t("settings.byokReset")}</button>
          <PopoverClose className="ks-byok-action">{t("settings.byokDone")}</PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function matchedText(text: string, query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return text;
  const lower = text.toLowerCase();
  const spans = [];
  let start = 0;
  for (let i = 0; i < text.length;) {
    const match = terms.find(term => lower.startsWith(term, i));
    if (!match) { i++; continue; }
    spans.push(text.slice(start, i), <mark key={i}>{text.slice(i, i + match.length)}</mark>);
    start = i += match.length;
  }
  return [...spans, text.slice(start)];
}

function ModelName({ model, query }: { model: ByokModelOption; query: string }) {
  const { id } = model;
  const slash = id.lastIndexOf("/") + 1;
  const maker = resolveModelProviderBrand({ model: id });
  return <>
    {maker ? <ModelProviderLogo brandId={maker.id} className="ks-byok-logo" /> : <Icon name="layers" />}
    <span className="ks-byok-id">
      {slash > 0 && <span>{matchedText(id.slice(0, slash), query)}</span>}
      {matchedText(id.slice(slash), query)}
    </span>
  </>;
}

export function AddModelsButton({ browser }: { browser: ModelBrowser }) {
  return <button type="button" id="byok-add-model-btn" className="ks-byok-action" onClick={() => openAddModels(browser)}>
    <Icon name="plus" />{t("settings.byokAdd")}
  </button>;
}

export function ByokModelList({ browser }: { browser: ModelBrowser }) {
  const { provider, baseUrl, scopeTab, models, activeModel, catalogRev, fetchingModels } = useStore(byokSettingsStore);
  const catalogDate = useStore(effortStore, s => s.updatedAt);
  const { view, saved, adding, pending } = useStore(browser);
  const isAdd = view === "add";
  const home = view === "home";
  const filter = isAdd ? adding : saved;
  const input = useRef<HTMLInputElement>(null);
  const [highlight, setHighlight] = useState("");
  const { options, fromEndpoint } = useMemo(
    () => modelCandidates(provider, baseUrl, scopeTab, models, isAdd),
    [provider, baseUrl, scopeTab, models, isAdd, catalogRev],
  );
  const families = useMemo(() => Array.from(new Set(options.map(m => modelFamily(m.id)).filter(Boolean))).sort(), [options]);
  const filtered = useMemo(() => filterModels(options, filter, provider, baseUrl),
    [options, filter, provider, baseUrl, catalogDate]);
  const loading = isAdd && fetchingModels && !fromEndpoint;
  const count = loading ? 0 : filtered.length;
  const pageCount = Math.ceil(count / PAGE_ROWS);
  const page = Math.max(0, Math.min(filter.page, pageCount - 1));
  const start = home ? 0 : page * PAGE_ROWS;
  const rows = loading ? [] : filtered.slice(start, start + (home ? HOME_ROWS : PAGE_ROWS));
  const hasFilter = Boolean(filter.query || filter.family || filter.adjustable || filter.hideAdded);
  const searchable = !home || options.length > HOME_ROWS || hasFilter;

  function update(patch: Partial<ModelFilter>) {
    const next = { ...filter, page: 0, ...patch };
    browser.setState(isAdd ? { adding: next } : { saved: next });
    setHighlight("");
  }

  function pick(id: string) {
    if (isAdd) {
      const next = new Set(pending);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      browser.setState({ pending: next });
    } else {
      selectByokActiveModel(id);
      browser.setState({ removed: null });
      setHighlight("");
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (isImeKey(e.nativeEvent)) return;
    if (e.key === "Escape") setHighlight("");
    const choices = rows.filter(m => !isAdd || !m.added);
    if (!choices.length || !["ArrowUp", "ArrowDown", "Enter"].includes(e.key)) return;
    e.preventDefault();
    const index = choices.findIndex(m => m.id === highlight);
    if (e.key === "Enter") {
      pick(choices[Math.max(index, 0)].id);
      return;
    }
    const next = e.key === "ArrowUp" ? (index <= 0 ? choices.length - 1 : index - 1) : (index + 1) % choices.length;
    setHighlight(choices[next].id);
  }

  const label = isAdd && !fromEndpoint ? t("settings.byokSourceFallback") : "";
  const resultText = tf("settings.byokResults", { n: count });
  return (
    <div className="ks-byok-list" data-home={home}>
      {home && <div className="ks-byok-line">
        <h3>{t("settings.byokAvailable")}</h3><AddModelsButton browser={browser} />
      </div>}
      <div className="ks-byok-list-well" id="byok-model-list">
        {searchable && <div className="ks-byok-search">
          <Icon name="search" />
          <input ref={input} id="byok-model-search" type="text" autoComplete="off" spellCheck={false}
            placeholder={t("settings.byokFind")} aria-label={t("settings.byokFind")} value={filter.query}
            onChange={e => update({ query: e.target.value })} onKeyDown={onKeyDown} onBlur={() => setHighlight("")} />
          {filter.query && <button type="button" className="ks-byok-action" aria-label={t("settings.byokClearSearch")}
            onClick={() => { update({ query: "" }); input.current?.focus(); }}><Icon name="close" /></button>}
          <FilterMenu adding={isAdd} filter={filter} families={families} update={update} />
        </div>}
        <div className="ks-byok-results" onPointerMove={() => { if (highlight) setHighlight(""); }}>
          {rows.map(model => {
            const { id, added } = model;
            const active = activeModel === id;
            const checked = isAdd ? pending.has(id) : active;
            const title = [id, model.name !== id && model.name, formatContextWindow(model.context)].filter(Boolean).join(", ");
            return (
              <div key={id} className="ks-byok-item" data-highlighted={highlight === id}>
                <button type="button" data-model-id={id} className="ks-byok-choice" title={title}
                  disabled={isAdd && added} onClick={() => pick(id)} aria-pressed={checked || (isAdd && added)}>
                  <ModelName model={model} query={filter.query} />
                  {(isAdd ? added : active) && <span className="ks-byok-default">
                    <Icon name="check" /><span>{t(isAdd ? "settings.byokAdded" : "settings.byokDefault")}</span>
                  </span>}
                  {isAdd && !added && <span className="ks-byok-checkbox">{checked && <Icon name="check" />}</span>}
                </button>
                {!isAdd && <DropdownMenu>
                  <DropdownMenuTrigger className="ks-byok-action" aria-label={tf("settings.byokManage", { id })}>
                    <Icon name="moreHorizontal" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem disabled={active} onClick={() => pick(id)}>
                      <Icon name="check" />{t("settings.byokSetDefault")}
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-rose-300" onClick={() => {
                      browser.setState({ removed: { models, activeModel } });
                      removeByokModel(id);
                    }}>
                      <Icon name="trash" />{t("settings.byokRemove")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>}
              </div>
            );
          })}
          {!count && <div className="ks-byok-empty">
            {isAdd && fetchingModels ? t("settings.byokFetchingModels") :
              t(home && !models.length ? "settings.byokEmpty" : "settings.byokNoResults")}
            <div className="ks-byok-line">
              {hasFilter && <button type="button" className="ks-byok-action" onClick={() => update(emptyFilter)}>{t("settings.byokClear")}</button>}
              {!isAdd && models.length > 0 && <button type="button" className="ks-byok-action" onClick={() => openAddModels(browser, true)}>
                {t("settings.byokLook")}<Icon name="arrowRight" />
              </button>}
            </div>
          </div>}
        </div>
        {home && count > HOME_ROWS && <button type="button" id="byok-browse-all" className="ks-byok-browse"
          onClick={() => browser.setState({ view: "all", removed: null })}>
          {tf(hasFilter ? "settings.byokMatches" : "settings.byokBrowse", { n: count })}<Icon name="chevronDown" />
        </button>}
        {home && count > 0 && count <= HOME_ROWS && hasFilter && <div className="ks-byok-browse">{resultText}</div>}
      </div>
      {!home && !loading && <div className="ks-byok-line ks-byok-pages">
        <span>{label} {pageCount > 1 ? (start + 1) + "–" + (start + rows.length) + " / " + count : resultText}</span>
        {pageCount > 1 && <div className="ks-byok-line">
          <button type="button" className="ks-byok-action" aria-label={t("settings.byokPrevious")} disabled={!page}
            onClick={() => update({ page: page - 1 })}><Icon name="chevronDown" /></button>
          <ByokSelect quiet label={tf("settings.byokPage", { n: page + 1 })} value={String(page)}
            items={Array.from({ length: pageCount }, (_, i) => [String(i), tf("settings.byokPage", { n: i + 1 })])}
            onChange={p => update({ page: Number(p) })} />
          <button type="button" className="ks-byok-action" aria-label={t("settings.byokNext")} disabled={page + 1 >= pageCount}
            onClick={() => update({ page: page + 1 })}><Icon name="chevronDown" /></button>
        </div>}
      </div>}
      <span className="ks-sr-only" aria-live="polite">{highlight || resultText}</span>
    </div>
  );
}
