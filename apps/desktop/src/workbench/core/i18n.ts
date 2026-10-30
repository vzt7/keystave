// zh/en HUD strings and the `t()` / `tf()` lookups.
import { I18N_EN } from "./i18nEn.ts";
import { I18N_ZH } from "./i18nZh.ts";
import { wb } from "./state.ts";
import type { LangCode } from "./types.ts";

export const I18N: Record<LangCode, Record<string, string>> = {
  zh: I18N_ZH,
  en: I18N_EN,
};

export function t(key: string): string {
  return I18N[wb.currentLang][key] ?? I18N.zh[key] ?? key;
}

export const TIMELINE_SUMMARIES_I18N: Record<LangCode, Record<string, string>> = {
  zh: {
    "2026-06-17": "初始背景与基线记录",
    "2026-06-18": "关键假设与方案提出",
    "2026-06-19": "核心决策与资源投入",
    "2026-06-20": "关联事项推进",
    "2026-06-25": "阶段性结果确认",
    "2026-06-26": "关键假设推翻与影响排查",
    "2026-06-27": "应对措施与调整方案",
    "2026-06-28": "方案优化与结果确认",
    "2026-06-30": "复盘总结与经验沉淀",
  },
  en: {
    "2026-06-17": "Initial Context & Baseline",
    "2026-06-18": "Core Hypothesis & Proposal",
    "2026-06-19": "Key Decision & Commitment",
    "2026-06-20": "Downstream Follow-Through",
    "2026-06-25": "Milestone Outcome",
    "2026-06-26": "Hypothesis Invalidated & Review",
    "2026-06-27": "Response & Adjustment Plan",
    "2026-06-28": "Solution Finalized",
    "2026-06-30": "Retrospective & Takeaways",
  },
};

export function tf(key: string, vars: Record<string, string | number>): string {
  return t(key).replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k] ?? ""));
}
