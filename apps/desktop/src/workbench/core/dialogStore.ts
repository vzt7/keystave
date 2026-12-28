// Pure `.ts` zustand/vanilla store coordinating all migrated React business dialogs.
// Legacy `.ts` modules open/close dialogs here without importing `.tsx`, while `modals.ts`
// queries `hasOpenDialog()` and `closeAll()` to keep Esc, shortcuts, and popups synchronized.
import { createStore } from "zustand/vanilla";
import type { WhatIfStepRelationKind } from "../../diffAndWhatIf.ts";
import {
  type ActionConfirmModalState,
  createInitialActionConfirmModalState,
} from "./hudModels.ts";
import { projectScope, type ProjectScope } from "./projectScope.ts";
import type { OpenNodeInspectorOptions } from "./hooks.ts";
import type {
  EdgeIntensityMode,
  LayoutAlgorithmId,
  ProjectDirectoryInspection,
  SettingsModalTabId,
  TerritoryPaddingMode,
} from "./types.ts";

export interface CreateDocDialogState {
  scope: ProjectScope;
  open: boolean;
  parentDir: string;
  seq: number;
}

export interface CreateWhatIfDialogState {
  scope: ProjectScope;
  open: boolean;
  defaultPivotNodeId: string;
  seq: number;
}

export interface EditWhatIfMetaDialogState {
  scope: ProjectScope;
  open: boolean;
  branchId: string;
  seq: number;
}

export interface WhatIfConfirmDialogState {
  scope: ProjectScope;
  open: boolean;
  action: "promote" | "discard";
  branchId: string;
  seq: number;
}

export interface WhatIfStepDialogState {
  scope: ProjectScope;
  open: boolean;
  branchId: string;
  editNodeId: string;
  defaultTargetNodeId: string;
  defaultRelation?: WhatIfStepRelationKind;
  seq: number;
}

export interface CreateProjectDialogState {
  open: boolean;
  inspection: ProjectDirectoryInspection | null;
  checkingPath: string | null;
  seq: number;
}

export interface RelocateProjectDialogState {
  open: boolean;
  projectId: string | null;
  seq: number;
}

export interface NodeInspectorDialogState {
  scope: ProjectScope;
  open: boolean;
  mode: OpenNodeInspectorOptions["mode"];
  nodeId: string;
  caseId: string;
  branchId: string;
  defaultKind?: string;
  defaultMaturity?: "draft" | "working" | "settled";
  seq: number;
}

export interface SettingsDialogState {
  open: boolean;
  activeTab: SettingsModalTabId;
  layoutAlgo: LayoutAlgorithmId;
  edgeIntensity: EdgeIntensityMode;
  territoryPadding: TerritoryPaddingMode;
  seq: number;
}

export interface EntityAvatarPickerDialogState {
  open: boolean;
  entityName: string;
  projectId: string;
  seq: number;
}

export interface OpenNodeInspectorDialogInput {
  mode: OpenNodeInspectorOptions["mode"];
  nodeId?: string;
  caseId: string;
  branchId: string;
  defaultKind?: string;
  defaultMaturity?: "draft" | "working" | "settled";
}

export interface OpenWhatIfStepDialogInput {
  branchId: string;
  editNodeId?: string;
  defaultTargetNodeId?: string;
  defaultRelation?: WhatIfStepRelationKind;
}

export interface DraftRecovery {
  location: string;
  markdown: string;
  copyPath: string | null;
  discard: () => void;
  saveCopy: () => Promise<void>;
}

export interface McpSelectionPreview {
  scope: ProjectScope;
  generations: string;
  day: string | null;
  count: number;
  text: string;
}

export interface DialogStoreState {
  organizer: { scope: string; model: string; view?: "destination" | "review" | "include"; selected?: string[] } | null;
  mcpSelection: McpSelectionPreview | null;
  draftRecovery: DraftRecovery | null;
  actionConfirm: ActionConfirmModalState;
  actionConfirmCallback: (() => void | Promise<void>) | null;
  createDoc: CreateDocDialogState;
  createWhatIf: CreateWhatIfDialogState;
  editWhatIfMeta: EditWhatIfMetaDialogState;
  whatIfConfirm: WhatIfConfirmDialogState;
  whatIfStep: WhatIfStepDialogState;
  createProject: CreateProjectDialogState;
  relocateProject: RelocateProjectDialogState;
  nodeInspector: NodeInspectorDialogState;
  settings: SettingsDialogState;
  entityAvatarPicker: EntityAvatarPickerDialogState;

  setActionConfirm(
    state: ActionConfirmModalState,
    callback: (() => void | Promise<void>) | null,
  ): void;
  clearActionConfirm(): void;

  openCreateDoc(scope: ProjectScope, parentDir?: string): void;
  closeCreateDoc(): void;

  openCreateWhatIf(scope: ProjectScope, defaultPivotNodeId?: string): void;
  closeCreateWhatIf(): void;

  openEditWhatIfMeta(scope: ProjectScope, branchId: string): void;
  closeEditWhatIfMeta(): void;

  openWhatIfConfirm(scope: ProjectScope, action: "promote" | "discard", branchId: string): void;
  closeWhatIfConfirm(): void;

  openWhatIfStep(scope: ProjectScope, input: OpenWhatIfStepDialogInput): void;
  closeWhatIfStep(): void;

  openCreateProject(): void;
  setCreateProjectInspection(inspection: ProjectDirectoryInspection | null, checkingPath?: string | null): void;
  closeCreateProject(): void;

  openRelocateProject(projectId: string): void;
  closeRelocateProject(): void;

  openNodeInspector(scope: ProjectScope, input: OpenNodeInspectorDialogInput): void;
  closeNodeInspector(): void;

  openSettings(tab?: SettingsModalTabId): void;
  setSettingsTab(tab: SettingsModalTabId): void;
  closeSettings(): void;
  syncSettingsCanvasPrefs(
    patch: Partial<Pick<SettingsDialogState, "layoutAlgo" | "edgeIntensity" | "territoryPadding">>,
  ): void;

  openEntityAvatarPicker(entityName: string, projectId?: string | null): void;
  closeEntityAvatarPicker(): void;

  hasOpenDialog(): boolean;
  closeAll(): boolean;
}

const INITIAL_CREATE_DOC: CreateDocDialogState = { scope: projectScope(null), open: false, parentDir: "", seq: 0 };
const INITIAL_CREATE_WHATIF: CreateWhatIfDialogState = {
  scope: projectScope(null),
  open: false,
  defaultPivotNodeId: "",
  seq: 0,
};
const INITIAL_EDIT_WHATIF_META: EditWhatIfMetaDialogState = {
  scope: projectScope(null),
  open: false,
  branchId: "",
  seq: 0,
};
const INITIAL_WHATIF_CONFIRM: WhatIfConfirmDialogState = {
  scope: projectScope(null),
  open: false,
  action: "promote",
  branchId: "",
  seq: 0,
};
const INITIAL_WHATIF_STEP: WhatIfStepDialogState = {
  scope: projectScope(null),
  open: false,
  branchId: "",
  editNodeId: "",
  defaultTargetNodeId: "",
  defaultRelation: undefined,
  seq: 0,
};
const INITIAL_CREATE_PROJECT: CreateProjectDialogState = {
  open: false,
  inspection: null,
  checkingPath: null,
  seq: 0,
};
const INITIAL_RELOCATE_PROJECT: RelocateProjectDialogState = {
  open: false,
  projectId: null,
  seq: 0,
};
const INITIAL_NODE_INSPECTOR: NodeInspectorDialogState = {
  scope: projectScope(null),
  open: false,
  mode: "create",
  nodeId: "",
  caseId: "",
  branchId: "main",
  defaultKind: undefined,
  defaultMaturity: undefined,
  seq: 0,
};
const INITIAL_SETTINGS: SettingsDialogState = {
  open: false,
  activeTab: "workspace",
  layoutAlgo: "dag_layered",
  edgeIntensity: "focus_reactive",
  territoryPadding: "standard",
  seq: 0,
};
const INITIAL_ENTITY_AVATAR_PICKER: EntityAvatarPickerDialogState = {
  open: false,
  entityName: "",
  projectId: "",
  seq: 0,
};

export const dialogStore = createStore<DialogStoreState>()((set, get) => ({
  actionConfirm: createInitialActionConfirmModalState(),
  actionConfirmCallback: null,
  organizer: null,
  mcpSelection: null,
  draftRecovery: null,
  createDoc: INITIAL_CREATE_DOC,
  createWhatIf: INITIAL_CREATE_WHATIF,
  editWhatIfMeta: INITIAL_EDIT_WHATIF_META,
  whatIfConfirm: INITIAL_WHATIF_CONFIRM,
  whatIfStep: INITIAL_WHATIF_STEP,
  createProject: INITIAL_CREATE_PROJECT,
  relocateProject: INITIAL_RELOCATE_PROJECT,
  nodeInspector: INITIAL_NODE_INSPECTOR,
  settings: INITIAL_SETTINGS,
  entityAvatarPicker: INITIAL_ENTITY_AVATAR_PICKER,

  setActionConfirm: (state, callback) =>
    set({
      actionConfirm: state,
      actionConfirmCallback: callback,
    }),

  clearActionConfirm: () =>
    set({
      actionConfirm: createInitialActionConfirmModalState(),
      actionConfirmCallback: null,
    }),

  openCreateDoc: (scope, parentDir = "") =>
    set((prev) => ({
      createDoc: {
        scope,
        open: true,
        parentDir,
        seq: prev.createDoc.seq + 1,
      },
    })),

  closeCreateDoc: () =>
    set((prev) => (prev.createDoc.open ? { createDoc: { ...prev.createDoc, open: false } } : prev)),

  openCreateWhatIf: (scope, defaultPivotNodeId = "") =>
    set((prev) => ({
      createWhatIf: {
        scope,
        open: true,
        defaultPivotNodeId,
        seq: prev.createWhatIf.seq + 1,
      },
    })),

  closeCreateWhatIf: () =>
    set((prev) =>
      prev.createWhatIf.open ? { createWhatIf: { ...prev.createWhatIf, open: false } } : prev,
    ),

  openEditWhatIfMeta: (scope, branchId) =>
    set((prev) => ({
      editWhatIfMeta: {
        scope,
        open: true,
        branchId,
        seq: prev.editWhatIfMeta.seq + 1,
      },
    })),

  closeEditWhatIfMeta: () =>
    set((prev) =>
      prev.editWhatIfMeta.open
        ? { editWhatIfMeta: { ...prev.editWhatIfMeta, open: false } }
        : prev,
    ),

  openWhatIfConfirm: (scope, action, branchId) =>
    set((prev) => ({
      whatIfConfirm: {
        scope,
        open: true,
        action,
        branchId,
        seq: prev.whatIfConfirm.seq + 1,
      },
    })),

  closeWhatIfConfirm: () =>
    set((prev) =>
      prev.whatIfConfirm.open ? { whatIfConfirm: { ...prev.whatIfConfirm, open: false } } : prev,
    ),

  openWhatIfStep: (scope, input) =>
    set((prev) => ({
      whatIfStep: {
        scope,
        open: true,
        branchId: input.branchId,
        editNodeId: input.editNodeId ?? "",
        defaultTargetNodeId: input.defaultTargetNodeId ?? "",
        defaultRelation: input.defaultRelation,
        seq: prev.whatIfStep.seq + 1,
      },
    })),

  closeWhatIfStep: () =>
    set((prev) =>
      prev.whatIfStep.open ? { whatIfStep: { ...prev.whatIfStep, open: false } } : prev,
    ),

  openCreateProject: () =>
    set((prev) => ({
      createProject: {
        open: true,
        inspection: null,
        checkingPath: null,
        seq: prev.createProject.seq + 1,
      },
    })),

  setCreateProjectInspection: (inspection, checkingPath = null) =>
    set((prev) => ({
      createProject: {
        ...prev.createProject,
        inspection,
        checkingPath,
      },
    })),

  closeCreateProject: () =>
    set((prev) =>
      prev.createProject.open || prev.createProject.inspection !== null
        ? { createProject: { ...prev.createProject, open: false, inspection: null, checkingPath: null } }
        : prev,
    ),

  openRelocateProject: (projectId) =>
    set((prev) => ({
      relocateProject: {
        open: true,
        projectId,
        seq: prev.relocateProject.seq + 1,
      },
    })),

  closeRelocateProject: () =>
    set((prev) =>
      prev.relocateProject.open || prev.relocateProject.projectId !== null
        ? { relocateProject: { ...prev.relocateProject, open: false, projectId: null } }
        : prev,
    ),

  openNodeInspector: (scope, input) =>
    set((prev) => ({
      nodeInspector: {
        scope,
        open: true,
        mode: input.mode,
        nodeId: input.nodeId ?? "",
        caseId: input.caseId,
        branchId: input.branchId,
        defaultKind: input.defaultKind,
        defaultMaturity: input.defaultMaturity,
        seq: prev.nodeInspector.seq + 1,
      },
    })),

  closeNodeInspector: () =>
    set((prev) =>
      prev.nodeInspector.open
        ? {
            nodeInspector: {
              ...prev.nodeInspector,
              open: false,
              defaultKind: undefined,
              defaultMaturity: undefined,
            },
          }
        : prev,
    ),

  openSettings: (tab) =>
    set((prev) => ({
      settings: {
        ...prev.settings,
        open: true,
        activeTab: tab ?? prev.settings.activeTab,
        seq: prev.settings.seq + 1,
      },
    })),

  setSettingsTab: (activeTab) =>
    set((prev) => ({
      settings: {
        ...prev.settings,
        activeTab,
      },
    })),

  closeSettings: () =>
    set((prev) =>
      prev.settings.open ? { settings: { ...prev.settings, open: false } } : prev,
    ),

  syncSettingsCanvasPrefs: (patch) =>
    set((prev) => {
      const nextLayout = patch.layoutAlgo ?? prev.settings.layoutAlgo;
      const nextEdge = patch.edgeIntensity ?? prev.settings.edgeIntensity;
      const nextPad = patch.territoryPadding ?? prev.settings.territoryPadding;
      if (
        nextLayout === prev.settings.layoutAlgo &&
        nextEdge === prev.settings.edgeIntensity &&
        nextPad === prev.settings.territoryPadding
      ) {
        return prev;
      }
      return {
        settings: {
          ...prev.settings,
          layoutAlgo: nextLayout,
          edgeIntensity: nextEdge,
          territoryPadding: nextPad,
        },
      };
    }),

  openEntityAvatarPicker: (entityName, projectId = "") =>
    set((prev) => ({
      entityAvatarPicker: {
        open: true,
        entityName: entityName.replace(/^@+/, "").trim(),
        projectId: String(projectId ?? "").trim(),
        seq: prev.entityAvatarPicker.seq + 1,
      },
    })),

  closeEntityAvatarPicker: () =>
    set((prev) =>
      prev.entityAvatarPicker.open
        ? { entityAvatarPicker: { ...prev.entityAvatarPicker, open: false } }
        : prev,
    ),

  hasOpenDialog: () => {
    const s = get();
    return (
      s.organizer !== null ||
      s.mcpSelection !== null ||
      s.draftRecovery !== null ||
      s.actionConfirm.isOpen ||
      s.createDoc.open ||
      s.createWhatIf.open ||
      s.editWhatIfMeta.open ||
      s.whatIfConfirm.open ||
      s.whatIfStep.open ||
      s.createProject.open ||
      s.relocateProject.open ||
      s.nodeInspector.open ||
      s.settings.open ||
      s.entityAvatarPicker.open
    );
  },

  closeAll: () => {
    const s = get();
    const hadAny =
      s.organizer !== null ||
      s.mcpSelection !== null ||
      s.draftRecovery !== null ||
      s.actionConfirm.isOpen ||
      s.actionConfirmCallback !== null ||
      s.createDoc.open ||
      s.createWhatIf.open ||
      s.editWhatIfMeta.open ||
      s.whatIfConfirm.open ||
      s.whatIfStep.open ||
      s.createProject.open ||
      s.relocateProject.open ||
      s.nodeInspector.open ||
      s.settings.open ||
      s.entityAvatarPicker.open;
    if (!hadAny) return false;
    set({
      organizer: null,
      mcpSelection: null,
      draftRecovery: null,
      actionConfirm: createInitialActionConfirmModalState(),
      actionConfirmCallback: null,
      createDoc: { ...s.createDoc, open: false },
      createWhatIf: { ...s.createWhatIf, open: false },
      editWhatIfMeta: { ...s.editWhatIfMeta, open: false },
      whatIfConfirm: { ...s.whatIfConfirm, open: false },
      whatIfStep: { ...s.whatIfStep, open: false },
      createProject: { ...s.createProject, open: false, inspection: null, checkingPath: null },
      relocateProject: { ...s.relocateProject, open: false, projectId: null },
      nodeInspector: {
        ...s.nodeInspector,
        open: false,
        defaultKind: undefined,
        defaultMaturity: undefined,
      },
      settings: { ...s.settings, open: false },
      entityAvatarPicker: { ...s.entityAvatarPicker, open: false },
    });
    return true;
  },
}));
