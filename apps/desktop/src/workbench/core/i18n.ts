// zh/en HUD strings and the `t()` / `tf()` lookups.
import { I18N_EN } from "./i18nEn.ts";
import { I18N_ZH } from "./i18nZh.ts";
import { wb } from "./state.ts";
import type { LangCode, RuntimeSnapshot } from "./types.ts";
import { type DesktopOsPlatform, resolveDesktopOsPlatform } from "./windowChrome.ts";

export const I18N: Record<LangCode, Record<string, string>> = {
  zh: I18N_ZH,
  en: I18N_EN,
};

const PLATFORM_SCOPED_I18N_KEYS = new Set([
  "top.revealFolderBtn",
  "top.revealFolderTitle",
  "tree.ctxRevealInFinder",
]);

export function resolveI18nText(
  lang: LangCode,
  key: string,
  platform?: DesktopOsPlatform,
): string | undefined {
  const dict = I18N[lang];
  const fallbackDict = I18N.zh;
  if (PLATFORM_SCOPED_I18N_KEYS.has(key)) {
    const resolvedPlatform = platform ?? resolveDesktopOsPlatform();
    const scopedKey = `${key}.${resolvedPlatform}`;
    if (dict[scopedKey] !== undefined) return dict[scopedKey];
    if (fallbackDict[scopedKey] !== undefined) return fallbackDict[scopedKey];
  }
  return dict[key] ?? fallbackDict[key];
}

export function projectReadOnlyMessage(snapshot: RuntimeSnapshot): string {
  if (snapshot.projects?.some(p => p.project_id === snapshot.active_project_id && p.path_missing)) {
    return t("modal.relocateTitle");
  }
  return t(snapshot.project_config_unreadable ? "doc.unreadableConfig" : "doc.newerFormatBadge");
}

export function t(key: string): string {
  return resolveI18nText(wb.currentLang, key) ?? key;
}

export function tf(key: string, vars: Record<string, string | number>): string {
  return t(key).replace(/\{(\w+)\}/g, (_m, k: string) => String(vars[k] ?? ""));
}
