import type {
  ByokRouterConfig,
  AppRuntimeMode,
  ProjectDirectoryInspection,
  SystemTrayStatusSnapshot,
  TrayIconStatusMode,
  ViewportDimension,
  VisualThemeId,
  WhatIfBranchDetail,
  WorkbenchHudSnapshot,
} from "./types.ts";
import { DEFAULT_CANVAS_THEME_ID } from "./workbench/canvas/theme/themeRegistry.ts";

export type TauriInvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/**
 * Tauri v2 IPC Client for the Keystave Obsidian Split IDE Workbench.
 * Calls native `src-tauri` commands when running inside Tauri v2 WebView,
 * or updates deterministic in-memory state when running in headless tests.
 */
export class KeystaveWorkbenchIpcClient {
  private invokeFn: TauriInvokeFn | null;
  private state: WorkbenchHudSnapshot;
  private whatIfSnapshots = new Map<
    string,
    {
      detail: WhatIfBranchDetail;
      activeFileContentBefore?: string;
      steps?: Array<{
        node_id: string;
        node_type: string;
        content: string;
        target_node_id: string;
        relation: string;
        event_time: string;
      }>;
    }
  >();
  private whatIfBranchSteps = new Map<
    string,
    Array<{
      node_id: string;
      node_type: string;
      content: string;
      target_node_id: string;
      relation: string;
      event_time: string;
    }>
  >();

  /** Emulated host-side key store; snapshots only expose `api_key_set` / `api_key_hint`. */
  private byokKeys: Record<"global" | "project", string> = { global: "", project: "" };

  constructor(invokeFn?: TauriInvokeFn, initialState?: WorkbenchHudSnapshot) {
    this.invokeFn = invokeFn ?? null;
    this.state = initialState ?? createDefaultHudSnapshot();
  }

  public getSnapshot(): WorkbenchHudSnapshot {
    return this.state;
  }

  public getWhatIfBranchSteps(branch_id: string) {
    const branchId = branch_id.startsWith("what-if/") ? branch_id : `what-if/${branch_id}`;
    return [...(this.whatIfBranchSteps.get(branchId) ?? [])];
  }

  /**
   * IPC 1: `set_viewport_dimension({ dimension: '2d' | '2.5d' | '3d' })`
   */
  public async setViewportDimension(dimension: ViewportDimension): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("set_viewport_dimension", { dimension });
    }
    this.state = {
      ...this.state,
      active_dimension: dimension,
      latest_frame: {
        ...this.state.latest_frame,
        active_dimension: dimension,
      },
    };
    return this.state;
  }

  /**
   * IPC 2: `set_scrubber_timestamp({ timestamp: string | null })`
   */
  public async setScrubberTimestamp(timestamp: string | null): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("set_scrubber_timestamp", { timestamp });
    }
    const isHistorical = timestamp !== null;
    this.state = {
      ...this.state,
      scrubber_timestamp: timestamp,
      latest_frame: {
        ...this.state.latest_frame,
        restored_falsified_nodes_at_scrubber: isHistorical ? 1 : 0,
      },
    };
    return this.state;
  }

  /**
   * IPC 3: `highlight_entity_thread({ entity_name: string | null })`
   */
  public async highlightEntityThread(entity_name: string | null): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("highlight_entity_thread", { entity_name });
    }
    this.state = {
      ...this.state,
      highlighted_entity: entity_name,
    };
    return this.state;
  }

  /**
   * IPC 4: `set_visual_theme({ theme_id: string })`
   */
  public async setVisualTheme(theme_id: VisualThemeId | string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("set_visual_theme", { theme_id });
    }
    this.state = {
      ...this.state,
      active_theme_id: theme_id,
      latest_frame: {
        ...this.state.latest_frame,
        active_theme_id: theme_id,
      },
    };
    return this.state;
  }

  /**
   * IPC 5: `set_active_branch({ branch_id: string, show_what_if_overlay: boolean })`
   */
  public async setActiveBranch(
    branch_id: string,
    show_what_if_overlay: boolean,
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("set_active_branch", { branch_id, show_what_if_overlay });
    }
    this.state = {
      ...this.state,
      active_branch_id: branch_id,
      show_what_if_overlay,
    };
    return this.state;
  }

  /**
   * IPC 6: `submit_cmd_k_dump({ case_id?: string, raw_text: string })`
   */
  public async submitCmdKDump(
    raw_text: string,
    case_id?: string,
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("submit_cmd_k_dump", { case_id, raw_text });
    }
    const targetCase = case_id ?? this.state.cases[0]?.case_id ?? "2026-sample-decision";
    const mutationId = `mut-${Date.now()}`;
    const prevMd = this.state.active_file_content;
    const newNodeLine = `- [decision] #d-${this.state.latest_frame.node_count + 100} @2026-10-15 ${raw_text}`;
    this.state = {
      ...this.state,
      active_file_content: `${this.state.active_file_content.trimEnd()}\n${newNodeLine}\n`,
      recent_mutations: [
        {
          mutation_id: mutationId,
          case_id: targetCase,
          file_path: this.state.active_file_path,
          source_channel: "gui-cmd-k",
          created_at: new Date().toISOString(),
          summary: raw_text,
          previous_markdown: prevMd,
          undone: false,
        },
        ...this.state.recent_mutations,
      ],
      latest_frame: {
        ...this.state.latest_frame,
        node_count: this.state.latest_frame.node_count + 1,
      },
    };
    return this.state;
  }

  /**
   * IPC 7: `undo_last_mutation({ mutation_id?: string })`
   */
  public async undoLastMutation(mutation_id?: string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("undo_last_mutation", { mutation_id });
    }
    const targetMut = mutation_id
      ? this.state.recent_mutations.find((m) => m.mutation_id === mutation_id)
      : this.state.recent_mutations[0];
    const remaining = mutation_id
      ? this.state.recent_mutations.filter((m) => m.mutation_id !== mutation_id)
      : this.state.recent_mutations.slice(1);

    let nextFileContent = this.state.active_file_content;
    if (
      targetMut &&
      targetMut.source_channel !== "what-if:discard" &&
      targetMut.source_channel !== "what-if-discard" &&
      typeof targetMut.previous_markdown === "string" &&
      targetMut.previous_markdown.length > 0
    ) {
      nextFileContent = targetMut.previous_markdown;
    }

    let nextBranches = this.state.what_if_branches;
    let nextDetails = this.state.what_if_details ?? [];
    if (targetMut) {
      const wiSnap = this.whatIfSnapshots.get(targetMut.mutation_id);
      if (wiSnap) {
        if (!nextBranches.includes(wiSnap.detail.branch_id)) {
          nextBranches = [...nextBranches, wiSnap.detail.branch_id];
        }
        nextDetails = [
          ...nextDetails.filter((d) => d.branch_id !== wiSnap.detail.branch_id),
          wiSnap.detail,
        ];
        if (wiSnap.steps) {
          this.whatIfBranchSteps.set(wiSnap.detail.branch_id, [...wiSnap.steps]);
        }
      }
    }

    const isDiscardUndo =
      targetMut?.source_channel === "what-if:discard" ||
      targetMut?.source_channel === "what-if-discard";

    this.state = {
      ...this.state,
      active_file_content: nextFileContent,
      what_if_branches: nextBranches,
      what_if_details: nextDetails,
      recent_mutations: remaining,
      latest_frame: {
        ...this.state.latest_frame,
        node_count: isDiscardUndo
          ? this.state.latest_frame.node_count + 2
          : Math.max(0, this.state.latest_frame.node_count - 1),
      },
    };
    return this.state;
  }

  /**
   * IPC 8: `open_markdown_file({ rel_path: string })`
   */
  public async openMarkdownFile(rel_path: string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("open_markdown_file", { rel_path });
    }
    this.state = {
      ...this.state,
      active_file_path: rel_path,
    };
    return this.state;
  }

  /**
   * IPC 9: `save_markdown_file({ rel_path: string, content: string })`
   */
  public async saveMarkdownFile(rel_path: string, content: string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("save_markdown_file", { rel_path, content });
    }
    const prevMd = this.state.active_file_content;
    const isChanged = prevMd !== content;
    const slug = rel_path.replace(/^(cases|sources|principles)\//, "").replace(/\.md$/, "");
    this.state = {
      ...this.state,
      active_file_path: rel_path,
      active_file_content: content,
      recent_mutations: isChanged
        ? [
            {
              mutation_id: `mut-edit-${Date.now()}`,
              case_id: slug,
              file_path: rel_path,
              source_channel: "editor-cm6",
              created_at: new Date().toISOString(),
              summary: `save ${rel_path}`,
              previous_markdown: prevMd,
              undone: false,
            },
            ...this.state.recent_mutations,
          ]
        : this.state.recent_mutations,
    };
    return this.state;
  }

  /**
   * IPC 10: `distill_principle({ title, content, linked_nodes })`
   */
  public async distillPrinciple(
    title: string,
    content: string,
    linked_nodes: string[] = [],
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("distill_principle", { title, content, linked_nodes });
    }
    const prinId = `#prin-${this.state.latest_frame.node_count + 101}`;
    const mutationId = `mut-prin-${Date.now()}`;
    this.state = {
      ...this.state,
      recent_mutations: [
        {
          mutation_id: mutationId,
          case_id: "core-principles",
          source_channel: "gui-agent-distill",
          created_at: new Date().toISOString(),
          summary: `${prinId}: ${title}`,
        },
        ...this.state.recent_mutations,
      ],
      latest_frame: {
        ...this.state.latest_frame,
        node_count: this.state.latest_frame.node_count + 1,
        edge_count: this.state.latest_frame.edge_count + linked_nodes.length,
      },
    };
    return this.state;
  }

  /**
   * IPC 11: `create_what_if_branch({ branch_slug, pivot_node_id, hypothesis_text, decision_text })`
   */
  public async createWhatIfBranch(
    branch_slug: string,
    pivot_node_id: string,
    hypothesis_text: string,
    decision_text: string,
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("create_what_if_branch", {
        branch_slug,
        pivot_node_id,
        hypothesis_text,
        decision_text,
      });
    }
    const branchId = branch_slug.startsWith("what-if/") ? branch_slug : `what-if/${branch_slug}`;
    const branches = this.state.what_if_branches.includes(branchId)
      ? this.state.what_if_branches
      : [...this.state.what_if_branches, branchId];
    const cleanPivot = pivot_node_id.replace(/^#/, "");
    const existingDetails = (this.state.what_if_details ?? []).filter(
      (d) => d.branch_id !== branchId,
    );
    const slugClean = branch_slug.replace(/^what-if\//, "");
    this.whatIfBranchSteps.set(branchId, [
      {
        node_id: `w-hyp-${slugClean}`,
        node_type: "note",
        content: hypothesis_text,
        target_node_id: cleanPivot,
        relation: "causes",
        event_time: "2026-06-27",
      },
      {
        node_id: `w-dec-${slugClean}`,
        node_type: "decision",
        content: decision_text,
        target_node_id: `w-hyp-${slugClean}`,
        relation: "causes",
        event_time: "2026-06-28",
      },
    ]);
    const nextDetail = {
      branch_id: branchId,
      parent_branch_id: "main",
      pivot_node_id: cleanPivot,
      case_id: this.state.cases[0]?.case_id ?? "2025-w-partnership",
      title: slugClean,
      hypothesis: hypothesis_text,
      node_count: 2,
    };
    this.state = {
      ...this.state,
      active_branch_id: branchId,
      show_what_if_overlay: true,
      what_if_branches: branches,
      what_if_details: [...existingDetails, nextDetail],
      latest_frame: {
        ...this.state.latest_frame,
        node_count: this.state.latest_frame.node_count + 2,
      },
    };
    return this.state;
  }

  /**
   * IPC 11b: `promote_what_if_branch({ branch_id, case_id? })`
   */
  public async promoteWhatIfBranch(
    branch_id: string,
    case_id?: string,
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("promote_what_if_branch", { branch_id, case_id });
    }
    const prevMd = this.state.active_file_content;
    const existingDetail = (this.state.what_if_details ?? []).find(
      (d) => d.branch_id === branch_id,
    );
    const targetCase =
      case_id ?? existingDetail?.case_id ?? this.state.cases[0]?.case_id ?? "2025-w-partnership";
    const snapDetail: WhatIfBranchDetail = existingDetail ?? {
      branch_id,
      parent_branch_id: "main",
      pivot_node_id: "f-101",
      case_id: targetCase,
      title: branch_id.replace(/^what-if\//, ""),
      hypothesis: `Counterfactual hypothesis (${branch_id})`,
      node_count: 2,
    };
    const mutationId = `mut-promote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const recordedSteps = this.whatIfBranchSteps.get(branch_id);
    this.whatIfSnapshots.set(mutationId, {
      detail: snapDetail,
      activeFileContentBefore: prevMd,
      steps: recordedSteps ? [...recordedSteps] : undefined,
    });
    const promotedLines =
      recordedSteps && recordedSteps.length > 0
        ? `\n${recordedSteps
            .map((step) => {
              const relLine =
                step.relation === "falsifies"
                  ? `  ! falsifies: #${step.target_node_id}`
                  : step.relation === "supersedes"
                    ? `  ~ supersedes: #${step.target_node_id}`
                    : step.relation === "supports"
                      ? `  <- supports: #${step.target_node_id}`
                      : step.relation === "depends_on"
                        ? `  -> depends_on: #${step.target_node_id}`
                        : `  <- causes: #${step.target_node_id}`;
              return `- [${step.node_type}] #${step.node_id} @${step.event_time} ${step.content}\n${relLine}`;
            })
            .join("\n")}\n`
        : existingDetail
          ? `\n- [note] #n-wi-${Date.now().toString().slice(-3)} @2026-06-20 ${existingDetail.hypothesis}\n  <- causes: #${existingDetail.pivot_node_id}\n`
          : `\n- [decision] #d-wi-${Date.now().toString().slice(-3)} @2026-06-20 Promoted ${branch_id}\n`;
    this.whatIfBranchSteps.delete(branch_id);
    this.state = {
      ...this.state,
      active_branch_id: "main",
      what_if_branches: this.state.what_if_branches.filter((b) => b !== branch_id),
      what_if_details: (this.state.what_if_details ?? []).filter((d) => d.branch_id !== branch_id),
      active_file_content: `${this.state.active_file_content.trimEnd()}${promotedLines}`,
      recent_mutations: [
        {
          mutation_id: mutationId,
          case_id: targetCase,
          file_path: `cases/${targetCase}.md`,
          source_channel: "what-if:promote",
          created_at: new Date().toISOString(),
          summary: `promote ${branch_id}`,
          previous_markdown: prevMd,
          undone: false,
        },
        ...this.state.recent_mutations,
      ],
    };
    return this.state;
  }

  /**
   * IPC 11c: `discard_what_if_branch({ branch_id })`
   */
  public async discardWhatIfBranch(branch_id: string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("discard_what_if_branch", { branch_id });
    }
    const existingDetail = (this.state.what_if_details ?? []).find(
      (d) => d.branch_id === branch_id,
    );
    const targetCase =
      existingDetail?.case_id ?? this.state.cases[0]?.case_id ?? "2025-w-partnership";
    const snapDetail: WhatIfBranchDetail = existingDetail ?? {
      branch_id,
      parent_branch_id: "main",
      pivot_node_id: "f-101",
      case_id: targetCase,
      title: branch_id.replace(/^what-if\//, ""),
      hypothesis: `Counterfactual hypothesis (${branch_id})`,
      node_count: 2,
    };
    const mutationId = `mut-discard-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const recordedStepsForDiscard = this.whatIfBranchSteps.get(branch_id);
    this.whatIfSnapshots.set(mutationId, {
      detail: snapDetail,
      steps: recordedStepsForDiscard ? [...recordedStepsForDiscard] : undefined,
    });
    this.whatIfBranchSteps.delete(branch_id);
    const previewMd = `## ${branch_id} (${snapDetail.title})\n> pivot: #${snapDetail.pivot_node_id} | hypothesis: ${snapDetail.hypothesis}\n\n- [decision] #d-wi-1 ${snapDetail.hypothesis}\n  <- causes: #${snapDetail.pivot_node_id}\n`;

    this.state = {
      ...this.state,
      active_branch_id:
        this.state.active_branch_id === branch_id ? "main" : this.state.active_branch_id,
      what_if_branches: this.state.what_if_branches.filter((b) => b !== branch_id),
      what_if_details: (this.state.what_if_details ?? []).filter((d) => d.branch_id !== branch_id),
      recent_mutations: [
        {
          mutation_id: mutationId,
          case_id: targetCase,
          file_path: `cases/${targetCase}.md`,
          source_channel: "what-if:discard",
          created_at: new Date().toISOString(),
          summary: `discard ${branch_id} (${snapDetail.title})`,
          previous_markdown: previewMd,
          undone: false,
        },
        ...this.state.recent_mutations,
      ],
    };
    return this.state;
  }

  /**
   * IPC 11d: `upsert_what_if_node({ branch_id, case_id?, node_id?, node_type, content, target_node_id, relation, event_time? })`
   */
  public async upsertWhatIfNode(params: {
    branch_id: string;
    case_id?: string;
    node_id?: string;
    node_type: string;
    content: string;
    target_node_id: string;
    relation: string;
    event_time?: string;
  }): Promise<WorkbenchHudSnapshot> {
    const branchId = params.branch_id.startsWith("what-if/")
      ? params.branch_id
      : `what-if/${params.branch_id}`;
    if (this.invokeFn) {
      await this.invokeFn("upsert_what_if_node", {
        ...params,
        branch_id: branchId,
      });
    }
    const prevSteps = this.whatIfBranchSteps.get(branchId) ?? [];
    const cleanNodeId = (params.node_id ?? "").trim().replace(/^#/, "");
    const existingIdx = cleanNodeId
      ? prevSteps.findIndex((s) => s.node_id === cleanNodeId)
      : -1;
    let resolvedId = cleanNodeId;
    if (!resolvedId) {
      const prefix =
        params.node_type === "decision"
          ? "w-dec"
          : params.node_type === "outcome"
            ? "w-out"
            : "w-step";
      let seq = 1;
      while (prevSteps.some((s) => s.node_id === `${prefix}-${seq}`)) {
        seq++;
      }
      resolvedId = `${prefix}-${seq}`;
    }
    const stepRecord = {
      node_id: resolvedId,
      node_type: params.node_type || "note",
      content: params.content,
      target_node_id: params.target_node_id.replace(/^#/, ""),
      relation: params.relation || "causes",
      event_time: params.event_time || "2026-06-28",
    };
    const nextSteps =
      existingIdx >= 0
        ? prevSteps.map((s, idx) => (idx === existingIdx ? stepRecord : s))
        : [...prevSteps, stepRecord];
    this.whatIfBranchSteps.set(branchId, nextSteps);
    const isAdded = existingIdx < 0;

    const nextDetails = (this.state.what_if_details ?? []).map((d) =>
      d.branch_id === branchId
        ? {
            ...d,
            node_count: isAdded ? d.node_count + 1 : d.node_count,
          }
        : d,
    );
    const branches = this.state.what_if_branches.includes(branchId)
      ? this.state.what_if_branches
      : [...this.state.what_if_branches, branchId];

    this.state = {
      ...this.state,
      active_branch_id: branchId,
      show_what_if_overlay: true,
      what_if_branches: branches,
      what_if_details: nextDetails,
      latest_frame: {
        ...this.state.latest_frame,
        node_count: isAdded
          ? this.state.latest_frame.node_count + 1
          : this.state.latest_frame.node_count,
      },
    };
    return this.state;
  }

  /**
   * IPC 11e: `delete_what_if_node({ branch_id, node_id })`
   */
  public async deleteWhatIfNode(
    branch_id: string,
    node_id: string,
  ): Promise<WorkbenchHudSnapshot> {
    const branchId = branch_id.startsWith("what-if/") ? branch_id : `what-if/${branch_id}`;
    const cleanNodeId = node_id.trim().replace(/^#/, "");
    if (this.invokeFn) {
      await this.invokeFn("delete_what_if_node", {
        branch_id: branchId,
        node_id: cleanNodeId,
      });
    }
    const prevSteps = this.whatIfBranchSteps.get(branchId) ?? [];
    if (
      !prevSteps.some((s) => s.node_id === cleanNodeId) &&
      this.state.active_file_content.includes(`#${cleanNodeId}`)
    ) {
      throw new Error(`Cannot delete baseline mainline node '#${cleanNodeId}' from ${branchId}`);
    }
    const nextSteps = prevSteps.filter((s) => s.node_id !== cleanNodeId);
    const wasRemoved = nextSteps.length < prevSteps.length;
    this.whatIfBranchSteps.set(branchId, nextSteps);

    const nextDetails = (this.state.what_if_details ?? []).map((d) =>
      d.branch_id === branchId
        ? {
            ...d,
            node_count: Math.max(0, d.node_count - 1),
          }
        : d,
    );

    this.state = {
      ...this.state,
      what_if_details: nextDetails,
      latest_frame: {
        ...this.state.latest_frame,
        node_count: wasRemoved
          ? Math.max(0, this.state.latest_frame.node_count - 1)
          : this.state.latest_frame.node_count,
      },
    };
    return this.state;
  }

  /**
   * IPC 13: `create_source_file({ source_id, title, content?, linked_case_id?, parent_dir? })`
   */
  public async createSourceFile(
    source_id: string,
    title: string,
    content?: string,
    linked_case_id?: string,
    parent_dir?: string,
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("create_source_file", {
        source_id,
        title,
        content,
        linked_case_id,
        parent_dir,
      });
    }
    const cleanId = source_id.replace(/^sources\//, "").replace(/\.(?:md|markdown|txt)$/i, "");
    const extMatch = /\.(md|markdown|txt)$/i.exec(source_id);
    const ext = extMatch ? `.${extMatch[1].toLowerCase()}` : ".md";
    const normParent = (parent_dir ?? "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/^sources\/?/, "");
    const subPath = normParent ? `${normParent}/${cleanId}${ext}` : `${cleanId}${ext}`;
    const relPath = `sources/${subPath}`;
    const bodyText =
      content ??
      `---\nsource_id: ${cleanId}\ntitle: "${title}"\nkind: source\n---\n\n# ${title}\n\n`;
    const nextFiles = this.state.vault_files.some((f) => f.rel_path === relPath)
      ? this.state.vault_files
      : [
          ...this.state.vault_files,
          { rel_path: relPath, id: cleanId, title, kind: "source" as const },
        ];
    const nextDirs = new Set(this.state.source_dirs ?? []);
    if (normParent) {
      const parts = normParent.split("/").filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        nextDirs.add(`sources/${parts.slice(0, i + 1).join("/")}`);
      }
    }
    this.state = {
      ...this.state,
      active_file_path: relPath,
      active_file_content: bodyText,
      vault_files: nextFiles,
      source_dirs: Array.from(nextDirs).sort(),
    };
    return this.state;
  }

  /**
   * IPC 13b: `inspect_project_directory({ path })`
   */
  public async inspectProjectDirectory(path: string): Promise<ProjectDirectoryInspection> {
    if (this.invokeFn) {
      return this.invokeFn<ProjectDirectoryInspection>("inspect_project_directory", { path });
    }
    const baseName = path.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || "project";
    const slug =
      `proj-${baseName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")}` || "proj-workspace";
    return {
      path,
      exists: true,
      is_dir: true,
      has_keystave_dir: false,
      has_git_repo: false,
      existing_source_count: 0,
      suggested_name: baseName,
      suggested_project_id: slug,
      already_registered_project_id: null,
    };
  }

  /**
   * IPC 13c: `open_or_init_project_directory({ path, name?, project_id?, mode?, description?, git_exclude_keystave? })`
   */
  public async openOrInitProjectDirectory(params: {
    path: string;
    name?: string;
    project_id?: string;
    mode?: string;
    description?: string;
    git_exclude_keystave?: boolean;
  }): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("open_or_init_project_directory", params);
    }
    const baseName =
      params.name?.trim() ||
      params.path.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() ||
      "project";
    this.state = {
      ...this.state,
      has_active_project: true,
      active_project_root: params.path,
      vault_name: baseName,
      active_mode: params.mode ?? this.state.active_mode,
    };
    return this.state;
  }

  /**
   * IPC 13d: `relocate_project_directory({ project_id, new_path })`
   */
  public async relocateProjectDirectory(
    project_id: string,
    new_path: string,
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("relocate_project_directory", { project_id, new_path });
    }
    this.state = {
      ...this.state,
      has_active_project: true,
      active_project_root: new_path,
      vault_name: project_id,
    };
    return this.state;
  }

  /**
   * IPC 13e: `remove_project_from_registry({ project_id })`
   */
  public async removeProjectFromRegistry(project_id: string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("remove_project_from_registry", { project_id });
    }
    if (this.state.vault_name === project_id) {
      this.state = {
        ...this.state,
        has_active_project: false,
        active_project_root: "",
        vault_name: "",
        active_file_path: "",
        active_file_content: "",
        vault_files: [],
        source_dirs: [],
      };
    }
    return this.state;
  }

  /**
   * IPC 13f: `create_source_directory({ rel_dir })`
   */
  public async createSourceDirectory(rel_dir: string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("create_source_directory", { rel_dir });
    }
    const norm = rel_dir
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/^sources\/?/, "");
    if (!norm) return this.state;
    const nextDirs = new Set(this.state.source_dirs ?? []);
    const parts = norm.split("/").filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      nextDirs.add(`sources/${parts.slice(0, i + 1).join("/")}`);
    }
    this.state = {
      ...this.state,
      source_dirs: Array.from(nextDirs).sort(),
    };
    return this.state;
  }

  /**
   * IPC 13g: `move_source_entry({ from_rel_path, to_dir, new_name? })`
   */
  public async moveSourceEntry(
    from_rel_path: string,
    to_dir: string,
    new_name?: string,
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("move_source_entry", { from_rel_path, to_dir, new_name });
    }
    const normFrom = from_rel_path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const fromFull = normFrom.startsWith("sources/") ? normFrom : `sources/${normFrom}`;
    const normToDir = to_dir
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/^sources\/?/, "");
    const baseName = (new_name?.trim() || fromFull.split("/").pop() || "").trim();
    const toSub = normToDir ? `${normToDir}/${baseName}` : baseName;
    const toFull = `sources/${toSub}`;

    const isDir = (this.state.source_dirs ?? []).some(
      (d) => d === fromFull || d.startsWith(`${fromFull}/`),
    );
    const remapPath = (p: string): string => {
      if (p === fromFull) return toFull;
      if (isDir && p.startsWith(`${fromFull}/`)) {
        return `${toFull}${p.slice(fromFull.length)}`;
      }
      return p;
    };

    const nextFiles = this.state.vault_files.map((f) => {
      const nextRel = remapPath(f.rel_path);
      return nextRel === f.rel_path ? f : { ...f, rel_path: nextRel };
    });
    const nextDirs = Array.from(
      new Set((this.state.source_dirs ?? []).map((d) => remapPath(d))),
    ).sort();

    // Rewrite `@source: sources/<old>...` citations in active case content
    const nextActiveContent = rewriteMockSourceCitations(
      this.state.active_file_content,
      fromFull,
      toFull,
      isDir,
    );
    const nextActivePath = remapPath(this.state.active_file_path);

    this.state = {
      ...this.state,
      active_file_path: nextActivePath,
      active_file_content: nextActiveContent,
      vault_files: nextFiles,
      source_dirs: nextDirs,
    };
    return this.state;
  }

  /**
   * IPC 13h: `trash_vault_entry({ rel_path })`
   */
  public async trashVaultEntry(rel_path: string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("trash_vault_entry", { rel_path });
    }
    const norm = rel_path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    const nextFiles = this.state.vault_files.filter(
      (f) => f.rel_path !== norm && !f.rel_path.startsWith(`${norm}/`),
    );
    const nextDirs = (this.state.source_dirs ?? []).filter(
      (d) => d !== norm && !d.startsWith(`${norm}/`),
    );
    const activeRemoved =
      this.state.active_file_path === norm ||
      this.state.active_file_path.startsWith(`${norm}/`);
    this.state = {
      ...this.state,
      active_file_path: activeRemoved ? (nextFiles[0]?.rel_path ?? "") : this.state.active_file_path,
      active_file_content: activeRemoved ? "" : this.state.active_file_content,
      vault_files: nextFiles,
      source_dirs: nextDirs,
    };
    return this.state;
  }

  /**
   * IPC 13i: `import_external_paths_to_source_dir({ external_paths, target_dir? })`
   */
  public async importExternalPathsToSourceDir(
    external_paths: string[],
    target_dir?: string,
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("import_external_paths_to_source_dir", {
        external_paths,
        target_dir,
      });
    }
    const normDir = (target_dir ?? "")
      .replace(/\\/g, "/")
      .replace(/^\/+|\/+$/g, "")
      .replace(/^sources\/?/, "");
    const nextFiles = [...this.state.vault_files];
    for (const extPath of external_paths) {
      const fileName = extPath.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || "";
      if (!/\.(?:md|markdown|txt)$/i.test(fileName)) continue;
      const relPath = normDir ? `sources/${normDir}/${fileName}` : `sources/${fileName}`;
      const id = fileName.replace(/\.(?:md|markdown|txt)$/i, "");
      if (!nextFiles.some((f) => f.rel_path === relPath)) {
        nextFiles.push({ rel_path: relPath, id, title: id, kind: "source" });
      }
    }
    this.state = {
      ...this.state,
      vault_files: nextFiles,
    };
    return this.state;
  }

  /**
   * IPC 14: `extract_from_source_to_case({ source_path, case_id?, raw_excerpt?, line_range? })`
   */
  public async extractFromSourceToCase(
    source_path: string,
    case_id?: string,
    raw_excerpt?: string,
    line_range?: string,
  ): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("extract_from_source_to_case", {
        source_path,
        case_id,
        raw_excerpt,
        line_range,
      });
    }
    const targetCase = case_id ?? this.state.cases[0]?.case_id ?? "2025-w-partnership";
    const targetRelPath = `cases/${targetCase}.md`;
    const newNodeId = `f-${this.state.latest_frame.node_count + 201}`;
    const excerptText = raw_excerpt ?? "从来源随写提炼的关键事实";
    const anchor = line_range ? `${source_path}#${line_range}` : source_path;
    const wovenBlock = `- [fact] #${newNodeId} @2026-06-26 ${excerptText}\n  - @source: ${anchor}`;
    const mutationId = `mut-src-${Date.now()}`;
    this.state = {
      ...this.state,
      active_file_path: targetRelPath,
      active_file_content: `${this.state.active_file_content.trimEnd()}\n${wovenBlock}\n`,
      recent_mutations: [
        {
          mutation_id: mutationId,
          case_id: targetCase,
          source_channel: "gui-source-extract",
          created_at: new Date().toISOString(),
          summary: `extract #${newNodeId} <- ${source_path}`,
        },
        ...this.state.recent_mutations,
      ],
      latest_frame: {
        ...this.state.latest_frame,
        node_count: this.state.latest_frame.node_count + 1,
      },
    };
    return this.state;
  }

  /**
   * IPC 15: `configure_byok_provider({ scope, override_global, enabled?, provider, model, models?, base_url, api_key?, api_key_env? })`
   *
   * Mirrors the host: snapshots carry `api_key_set` / `api_key_hint` only, and an omitted
   * `api_key` keeps the stored key while provider and base URL stay the same.
   */
  public async configureByokProvider(params: {
    scope: "global" | "project";
    override_global: boolean;
    enabled?: boolean;
    provider: string;
    model: string;
    models?: string[];
    base_url: string;
    api_key?: string;
    api_key_env?: string;
  }): Promise<WorkbenchHudSnapshot> {
    const normalizedModels = Array.from(
      new Set(
        [params.model, ...(params.models ?? [])]
          .map((m) => (m ?? "").trim())
          .filter((m) => m.length > 0),
      ),
    );
    const primaryModel = normalizedModels[0] ?? params.model;
    const enabled = params.enabled ?? true;
    const apiKeyEnv = params.api_key_env ?? "";

    if (this.invokeFn) {
      await this.invokeFn("configure_byok_provider", {
        scope: params.scope,
        override_global: params.override_global,
        enabled,
        provider: params.provider,
        model: primaryModel,
        models: normalizedModels,
        base_url: params.base_url,
        api_key: params.api_key,
        api_key_env: apiKeyEnv,
      });
    }
    const prevByok = this.state.byok ?? {
      global_config: createDefaultRouterConfig(),
      project_override_enabled: false,
      project_config: createDefaultRouterConfig(),
      effective_config: createDefaultRouterConfig(),
      byok_configured: false,
      api_key_env_present: false,
    };

    const prevScope = params.scope === "global" ? prevByok.global_config : prevByok.project_config;
    const sameEndpoint =
      providerProtocol(prevScope.provider) === providerProtocol(params.provider) &&
      prevScope.base_url.trim() === params.base_url.trim();
    const storedKey =
      params.api_key !== undefined
        ? params.api_key.trim()
        : sameEndpoint
          ? this.byokKeys[params.scope]
          : "";
    this.byokKeys = { ...this.byokKeys, [params.scope]: storedKey };
    const nextScope = {
      enabled,
      provider: params.provider,
      model: primaryModel,
      models: normalizedModels,
      base_url: params.base_url,
      api_key_env: apiKeyEnv,
      override_global: params.scope === "project" ? params.override_global : false,
      ...describeStoredApiKey(storedKey),
    };
    const nextGlobal = params.scope === "global" ? nextScope : prevByok.global_config;
    const nextProject = params.scope === "project" ? nextScope : prevByok.project_config;

    const overrideEnabled = Boolean(nextProject.override_global);
    const effective = overrideEnabled ? nextProject : nextGlobal;
    const isLocalExempt =
      effective.provider === "ollama" ||
      effective.provider === "magpie" ||
      effective.provider === "embedded-pi" ||
      effective.base_url.includes("127.0.0.1") ||
      effective.base_url.includes("localhost");
    const hasKey = Boolean(effective.api_key_set);
    const byokConfigured =
      Boolean(effective.enabled) &&
      Boolean(effective.model.trim()) &&
      Boolean(effective.base_url.trim()) &&
      (isLocalExempt || hasKey);

    this.state = {
      ...this.state,
      byok: {
        global_config: nextGlobal,
        project_override_enabled: overrideEnabled,
        project_config: nextProject,
        effective_config: effective,
        byok_configured: byokConfigured,
        api_key_env_present: hasKey,
      },
    };
    return this.state;
  }

  /**
   * IPC 16: `set_app_runtime_mode({ mode: 'workbench' | 'headless_mcp' })`
   */
  public async setAppRuntimeMode(mode: AppRuntimeMode): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("set_app_runtime_mode", { mode });
    }
    const prevTray = this.state.system_tray ?? createDefaultSystemTraySnapshot();
    const isHeadless = mode === "headless_mcp";
    this.state = {
      ...this.state,
      latest_frame: {
        ...this.state.latest_frame,
        frame_time_micros: isHeadless ? 0 : 1420,
      },
      system_tray: {
        ...prevTray,
        tray_icon_visible: true,
        runtime_mode: mode,
        window_visible: !isHeadless,
        desktop_shell_released: isHeadless,
        close_to_tray_enabled: prevTray.close_to_tray_enabled ?? true,
        gpu_rendering_suspended: isHeadless,
        builtin_mcp_active: true,
      },
    };
    return this.state;
  }

  /**
   * IPC 16b: `enter_lightweight_mcp_mode({})`
   */
  public async enterLightweightMcpMode(): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("enter_lightweight_mcp_mode", {});
    }
    return this.setAppRuntimeMode("headless_mcp");
  }

  /**
   * IPC 16c: `wake_workbench_from_tray({})`
   */
  public async wakeWorkbenchFromTray(): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("wake_workbench_from_tray", {});
    }
    return this.setAppRuntimeMode("workbench");
  }

  /**
   * IPC 16d: `set_close_to_tray_enabled({ enabled: boolean })`
   */
  public async setCloseToTrayEnabled(enabled: boolean): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("set_close_to_tray_enabled", { enabled });
    }
    const prevTray = this.state.system_tray ?? createDefaultSystemTraySnapshot();
    this.state = {
      ...this.state,
      system_tray: {
        ...prevTray,
        close_to_tray_enabled: enabled,
      },
    };
    return this.state;
  }

  /**
   * IPC 16e: `set_active_project_mode({ mode: string })`
   */
  public async setActiveProjectMode(mode: string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("set_active_project_mode", { mode });
    }
    this.state = {
      ...this.state,
      active_mode: mode,
    };
    return this.state;
  }

  /**
   * IPC 16f: `rebuild_active_vault_index({})`
   */
  public async rebuildActiveVaultIndex(): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("rebuild_active_vault_index", {});
    }
    return this.state;
  }

  /**
   * IPC 16g: `set_mcp_project_scope({ scope: 'all' | '<project_id>' })`
   */
  public async setMcpProjectScope(scope: string): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("set_mcp_project_scope", { scope });
    }
    const normalized = scope.trim() || "all";
    const prevTray = this.state.system_tray ?? createDefaultSystemTraySnapshot();
    this.state = {
      ...this.state,
      vault_name: normalized === "all" ? this.state.vault_name : normalized,
      system_tray: {
        ...prevTray,
        mcp_project_scope: normalized,
      },
    };
    return this.state;
  }

  /**
   * IPC 16h: `configure_system_tray_display({ icon_status_mode?, menu_show_status?, mcp_project_scope? })`
   */
  public async configureSystemTrayDisplay(params: {
    icon_status_mode?: TrayIconStatusMode;
    menu_show_status?: boolean;
    mcp_project_scope?: string;
  }): Promise<WorkbenchHudSnapshot> {
    if (this.invokeFn) {
      await this.invokeFn("configure_system_tray_display", params);
    }
    const prevTray = this.state.system_tray ?? createDefaultSystemTraySnapshot();
    const nextScope = params.mcp_project_scope?.trim() || prevTray.mcp_project_scope || "all";
    this.state = {
      ...this.state,
      vault_name: nextScope === "all" ? this.state.vault_name : nextScope,
      system_tray: {
        ...prevTray,
        mcp_project_scope: nextScope,
        tray_icon_status_mode:
          params.icon_status_mode ?? prevTray.tray_icon_status_mode ?? "none",
        tray_menu_show_status:
          params.menu_show_status ?? prevTray.tray_menu_show_status ?? false,
      },
    };
    return this.state;
  }

  /**
   * IPC 17: `dispatch_builtin_mcp_rpc({ agent_name?, rpc })`
   */
  public async dispatchBuiltinMcpRpc(params: {
    agent_name?: string;
    rpc: {
      jsonrpc?: string;
      id?: number | string;
      method: string;
      params?: Record<string, unknown>;
    };
  }): Promise<{ rpc_response: Record<string, unknown>; snapshot: WorkbenchHudSnapshot }> {
    const channel = params.agent_name?.trim() || "mcp:desktop-headless";
    if (this.invokeFn) {
      await this.invokeFn("dispatch_builtin_mcp_rpc", params);
    }
    const prevTray = this.state.system_tray ?? createDefaultSystemTraySnapshot();
    const method = params.rpc.method;
    const toolName =
      method === "tools/call"
        ? String((params.rpc.params as { name?: string } | undefined)?.name ?? "tools/call")
        : method;

    let nextFileContent = this.state.active_file_content;
    let nextMutations = this.state.recent_mutations;
    let nextNodeCount = this.state.latest_frame.node_count;

    if (method === "tools/call" && toolName === "keystave_upsert") {
      const args = (params.rpc.params as { arguments?: Record<string, unknown> } | undefined)
        ?.arguments;
      const caseId = String(args?.case_id ?? this.state.cases[0]?.case_id ?? "2025-w-partnership");
      const nodes = Array.isArray(args?.nodes)
        ? (args?.nodes as Array<{ id?: string; node_type?: string; content?: string }>)
        : [];
      const firstNode = nodes[0] ?? {
        id: `d-${nextNodeCount + 100}`,
        node_type: "decision",
        content: "Headless MCP upsert node",
      };
      const prevMd = this.state.active_file_content;
      const cleanId = String(firstNode.id ?? `d-${nextNodeCount + 100}`).replace(/^#/, "");
      const nodeType = String(firstNode.node_type ?? "decision");
      const content = String(firstNode.content ?? "Headless MCP upsert node");
      nextFileContent = `${prevMd.trimEnd()}\n- [${nodeType}] #${cleanId} @2026-07-12 ${content}\n`;
      nextMutations = [
        {
          mutation_id: `mut-mcp-${Date.now()}`,
          case_id: caseId,
          file_path: `cases/${caseId}.md`,
          source_channel: channel,
          created_at: new Date().toISOString(),
          summary: `Upserted #${cleanId}: ${content}`,
          previous_markdown: prevMd,
          undone: false,
        },
        ...this.state.recent_mutations,
      ];
      nextNodeCount += Math.max(1, nodes.length);
    }

    this.state = {
      ...this.state,
      active_file_content: nextFileContent,
      recent_mutations: nextMutations,
      latest_frame: {
        ...this.state.latest_frame,
        node_count: nextNodeCount,
      },
      system_tray: {
        ...prevTray,
        mcp_call_count: prevTray.mcp_call_count + 1,
        last_mcp_tool: toolName,
        last_mcp_agent: channel,
      },
    };

    return {
      rpc_response: {
        jsonrpc: "2.0",
        id: params.rpc.id ?? 1,
        result: {
          isError: false,
          tool: toolName,
          channel,
        },
      },
      snapshot: this.state,
    };
  }

  /**
   * Handles keyboard shortcuts `1` (2D Blueprint), `2` (2.5D Tactical Sandbox), `3` (3D Chronos Corridor).
   */
  public async handleViewportShortcut(key: string): Promise<WorkbenchHudSnapshot | null> {
    if (key === "1") {
      return this.setViewportDimension("2d");
    }
    if (key === "2") {
      return this.setViewportDimension("2.5d");
    }
    if (key === "3") {
      return this.setViewportDimension("3d");
    }
    return null;
  }
}

export function createDefaultSystemTraySnapshot(): SystemTrayStatusSnapshot {
  return {
    tray_icon_visible: true,
    runtime_mode: "workbench",
    window_visible: true,
    desktop_shell_released: false,
    close_to_tray_enabled: true,
    mcp_project_scope: "all",
    tray_icon_status_mode: "none",
    tray_menu_show_status: false,
    gpu_rendering_suspended: false,
    builtin_mcp_active: true,
    mcp_vault_path: "./my-universe",
    builtin_mcp_stdio_cmd: 'keystave-desktop-tauri --mcp --vault "./my-universe"',
    builtin_mcp_http_endpoint: "http://127.0.0.1:4319/api/mcp",
    mcp_call_count: 1,
    last_mcp_tool: "keystave_upsert",
    last_mcp_agent: "mcp-cc",
  };
}

export function createDefaultHudSnapshot(): WorkbenchHudSnapshot {
  const defaultRouter = createDefaultRouterConfig();
  return {
    vault_name: "my-universe",
    active_mode: "decision_os",
    active_dimension: "2.5d",
    active_theme_id: DEFAULT_CANVAS_THEME_ID,
    active_branch_id: "main",
    show_what_if_overlay: true,
    what_if_branches: ["what-if/accept-offer"],
    what_if_details: [
      {
        branch_id: "what-if/accept-offer",
        parent_branch_id: "main",
        pivot_node_id: "f-101",
        case_id: "2025-w-partnership",
        title: "强制托管反事实推演",
        hypothesis: "假说：在签署合作意向书时强制要求三方银行共管账户与书面止损红线",
        node_count: 2,
      },
    ],
    scrubber_timestamp: null,
    highlighted_entity: null,
    active_file_path: "cases/2025-w-partnership.md",
    active_file_content: `---
case_id: 2025-w-partnership
title: "2025 W 合伙立项与止损复盘"
mode: decision_os
track: Core-Business
tags: [partnership, postmortem]
status: active
---

# 2025 W 合伙立项与止损复盘

## 立项与尽调脉络
- [fact] #f-101 @2026-06-17 @W女士 @老张 与 @W女士 签署合作意向书
  -> links: #prin-001
  - @source: sources/2026-06-17-w-meeting.md#L6-L10 "6月17日晚间语音通话随记"
- [note] #n-301 (falsified @2026-06-26) @2026-06-18 @W女士 假说：可跳过书面止损协议先行垫资
  <- causes: #f-101
- [decision] #d-401 (stale) @2026-06-19 @W女士 @老张 决策：基于假说 #n-301 提前锁定算力
  <- causes: #n-301
- [fact] #f-102 @2026-06-26 @W女士 尽调发现 @W女士 核心资质造假且资金链已断裂
  ! falsifies: #n-301
  - @source: sources/2026-06-26-due-diligence-raw.md#L6-L12 "尽调原始录音与流水摘要"
`,
    vault_files: [
      {
        rel_path: "cases/2025-w-partnership.md",
        id: "2025-w-partnership",
        title: "2025 W 合伙立项与止损复盘",
        kind: "case",
      },
      {
        rel_path: "sources/2026-06-17-w-meeting.md",
        id: "2026-06-17-w-meeting",
        title: "6月17日晚间与 W 女士语音通话随记",
        kind: "source",
      },
      {
        rel_path: "principles/core-principles.md",
        id: "core-principles",
        title: "核心决策原则库",
        kind: "principle",
      },
    ],
    entity_names: ["W女士", "老张", "主角林恩"],
    cases: [
      {
        case_id: "2025-w-partnership",
        title: "2025 W 合伙立项与止损复盘",
        track: "Core-Business",
        tags: ["partnership", "postmortem"],
        status: "active",
        summary: "复盘 W 合伙立项中的非破坏性假说证伪与止损决策。",
      },
    ],
    recent_mutations: [
      {
        mutation_id: "mut-001",
        case_id: "2025-w-partnership",
        file_path: "cases/2025-w-partnership.md",
        source_channel: "mcp-cc",
        created_at: "2026-10-15T09:00:00Z",
        summary: "+2 nodes (cc)",
        previous_markdown: `---
case_id: 2025-w-partnership
title: "2025 W 合伙立项与止损复盘"
mode: decision_os
track: Core-Business
tags: [partnership, postmortem]
status: active
---

# 2025 W 合伙立项与止损复盘

## 立项与尽调脉络
- [fact] #f-101 @2026-06-17 @W女士 @老张 与 @W女士 签署合作意向书
  -> links: #prin-001
  - @source: sources/2026-06-17-w-meeting.md#L6-L10 "6月17日晚间语音通话随记"
- [note] #n-301 @2026-06-18 @W女士 假说：可跳过书面止损协议先行垫资
  <- causes: #f-101
`,
        undone: false,
      },
    ],
    latest_frame: {
      frame_time_micros: 1420,
      node_count: 12,
      edge_count: 15,
      active_visible_nodes_at_scrubber: 12,
      restored_falsified_nodes_at_scrubber: 0,
      active_theme_id: DEFAULT_CANVAS_THEME_ID,
      active_dimension: "2.5d",
    },
    byok: {
      global_config: { ...defaultRouter },
      project_override_enabled: false,
      project_config: { ...defaultRouter },
      effective_config: { ...defaultRouter },
      byok_configured: false,
      api_key_env_present: false,
    },
    system_tray: createDefaultSystemTraySnapshot(),
  };
}

function createDefaultRouterConfig(): ByokRouterConfig {
  return {
    enabled: false,
    provider: "ollama",
    model: "qwen2.5:14b",
    models: ["qwen2.5:14b", "qwen2.5:7b"],
    base_url: "http://127.0.0.1:11434/v1",
    api_key_env: "",
    override_global: false,
    api_key_set: false,
    api_key_hint: "",
    api_key_available: false,
  };
}

/** Same masking as the host's `ByokRouterView`: `••••` plus the key's last four plain characters. */
function describeStoredApiKey(
  key: string,
): Pick<ByokRouterConfig, "api_key_set" | "api_key_hint" | "api_key_available"> {
  if (!key) return { api_key_set: false, api_key_hint: "", api_key_available: false };
  const tail = Array.from(key).slice(-4).filter((c) => /[A-Za-z0-9_-]/.test(c)).join("");
  return { api_key_set: true, api_key_hint: `••••${tail}`, api_key_available: true };
}

/** Mirrors the host's `provider_protocol`: gateway ids all speak the OpenAI-compatible protocol. */
function providerProtocol(provider: string): "anthropic" | "openai" | "openai-compatible" {
  const id = provider.trim().toLowerCase();
  return id === "anthropic" || id === "openai" ? id : "openai-compatible";
}

function rewriteMockSourceCitations(
  markdown: string,
  fromFull: string,
  toFull: string,
  isDir: boolean,
): string {
  if (!markdown || fromFull === toFull) return markdown;
  return markdown.replace(
    /(@source:\s*)(sources\/[^\s"#]+)((?:#L\d+(?:-L?\d+)?)?)/g,
    (full, prefix: string, pathToken: string, lineAnchor: string) => {
      if (pathToken === fromFull) {
        return `${prefix}${toFull}${lineAnchor}`;
      }
      if (isDir && pathToken.startsWith(`${fromFull}/`)) {
        return `${prefix}${toFull}${pathToken.slice(fromFull.length)}${lineAnchor}`;
      }
      return full;
    },
  );
}
