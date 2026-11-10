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

export function tf(key: string, vars: Record<string, string | number>): string {
  return t(key).replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k] ?? ""));
}
