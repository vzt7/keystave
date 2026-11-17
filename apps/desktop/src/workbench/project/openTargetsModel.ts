// Pure model for the topbar multi-app "Open With" split button and dropdown menu.
import { type DesktopOsPlatform, resolveDesktopOsPlatform } from "../core/windowChrome.ts";
import type {
  LangCode,
  OpenTargetCategory,
  OpenTargetDescriptor,
  OpenTargetId,
} from "../core/types.ts";

export const OPEN_TARGET_STORAGE_KEY = "keystave_last_open_target_v1";

const VALID_OPEN_TARGET_IDS: ReadonlySet<OpenTargetId> = new Set<OpenTargetId>([
  "finder",
  "explorer",
  "file_manager",
  "obsidian",
  "typora",
  "ghostty",
  "warp",
  "iterm2",
  "terminal",
  "windows_terminal",
  "powershell",
  "kitty",
  "alacritty",
  "gnome_terminal",
  "konsole",
]);

const CATEGORY_ORDER: readonly OpenTargetCategory[] = ["file_manager", "notes", "terminal"];

export function isValidOpenTargetId(raw: unknown): raw is OpenTargetId {
  return typeof raw === "string" && VALID_OPEN_TARGET_IDS.has(raw as OpenTargetId);
}

export function resolveDefaultFileManagerTargetId(
  platform: DesktopOsPlatform = resolveDesktopOsPlatform(),
): OpenTargetId {
  if (platform === "windows") return "explorer";
  if (platform === "linux") return "file_manager";
  return "finder";
}

export function buildBrowserFallbackOpenTargets(
  platform: DesktopOsPlatform = resolveDesktopOsPlatform(),
): OpenTargetDescriptor[] {
  const id = resolveDefaultFileManagerTargetId(platform);
  const label =
    id === "explorer" ? "Explorer" : id === "file_manager" ? "File Manager" : "Finder";
  return [
    {
      id,
      label,
      category: "file_manager",
    },
  ];
}

export function readPersistedOpenTargetId(
  storage: Pick<Storage, "getItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : undefined,
): OpenTargetId | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(OPEN_TARGET_STORAGE_KEY);
    return isValidOpenTargetId(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writePersistedOpenTargetId(
  targetId: OpenTargetId,
  storage: Pick<Storage, "setItem"> | null | undefined =
    typeof window !== "undefined" ? window.localStorage : undefined,
): void {
  if (!storage) return;
  try {
    storage.setItem(OPEN_TARGET_STORAGE_KEY, targetId);
  } catch {
    // Storage quota or privacy mode: ignore cleanly.
  }
}

export function resolvePreferredOpenTarget(
  targets: readonly OpenTargetDescriptor[],
  persistedTargetId: OpenTargetId | null,
  platform: DesktopOsPlatform = resolveDesktopOsPlatform(),
): OpenTargetDescriptor {
  if (persistedTargetId) {
    const matched = targets.find((t) => t.id === persistedTargetId);
    if (matched) return matched;
  }
  const fileManager = targets.find((t) => t.category === "file_manager");
  if (fileManager) return fileManager;
  if (targets.length > 0) return targets[0];
  return buildBrowserFallbackOpenTargets(platform)[0];
}

export function formatOpenTargetDisplayName(
  target: Pick<OpenTargetDescriptor, "id" | "label">,
  lang: LangCode,
): string {
  if (lang === "zh") {
    switch (target.id) {
      case "explorer":
        return "资源管理器";
      case "file_manager":
        return "文件管理器";
      case "terminal":
        return "终端";
      case "gnome_terminal":
        return "GNOME 终端";
      default:
        return target.label;
    }
  }
  return target.label;
}

export function formatOpenTargetPrimaryLabel(
  target: Pick<OpenTargetDescriptor, "id" | "label">,
  lang: LangCode,
): string {
  const name = formatOpenTargetDisplayName(target, lang);
  return lang === "zh" ? `在 ${name} 中打开` : `Open in ${name}`;
}

export function formatOpenTargetPrimaryTitle(
  target: Pick<OpenTargetDescriptor, "id" | "label">,
  lang: LangCode,
): string {
  const name = formatOpenTargetDisplayName(target, lang);
  return lang === "zh" ? `在 ${name} 中打开项目目录` : `Open project folder in ${name}`;
}

export function formatOpenTargetMenuLabel(
  target: Pick<OpenTargetDescriptor, "id" | "label">,
  lang: LangCode,
): string {
  return formatOpenTargetDisplayName(target, lang);
}

export function formatOpenTargetCategoryHeading(
  category: OpenTargetCategory,
  lang: LangCode,
): string {
  if (lang === "zh") {
    switch (category) {
      case "file_manager":
        return "文件目录";
      case "notes":
        return "笔记应用";
      case "terminal":
        return "终端";
    }
  }
  switch (category) {
    case "file_manager":
      return "Files";
    case "notes":
      return "Notes";
    case "terminal":
      return "Terminal";
  }
}

export function groupOpenTargets(
  targets: readonly OpenTargetDescriptor[],
): Array<{ category: OpenTargetCategory; items: OpenTargetDescriptor[] }> {
  const groups: Array<{ category: OpenTargetCategory; items: OpenTargetDescriptor[] }> = [];
  for (const category of CATEGORY_ORDER) {
    const items = targets.filter((t) => t.category === category);
    if (items.length > 0) {
      groups.push({ category, items });
    }
  }
  return groups;
}
