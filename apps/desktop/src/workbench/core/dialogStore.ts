// Pure `.ts` zustand/vanilla store coordinating all migrated React business dialogs.
// Legacy `.ts` modules open/close dialogs here without importing `.tsx`, while `modals.ts`
// queries `hasOpenDialog()` and `closeAll()` to keep Esc, shortcuts, and popups synchronized.
import { createStore } from "zustand/vanilla";
import type { WhatIfStepRelationKind } from "../../diffAndWhatIf.ts";
import {
  type ActionConfirmModalState,
  createInitialActionConfirmModalState,
} from "./hudModels.ts";

export interface CreateDocDialogState {
  open: boolean;
  parentDir: string;
  seq: number;
}

export interface CreateWhatIfDialogState {
  open: boolean;
  defaultPivotNodeId: string;
  seq: number;
}

export interface WhatIfStepDialogState {
  open: boolean;
  branchId: string;
  editNodeId: string;
  defaultTargetNodeId: string;
  defaultRelation?: WhatIfStepRelationKind;
  seq: number;
}

export interface OpenWhatIfStepDialogInput {
  branchId: string;
  editNodeId?: string;
  defaultTargetNodeId?: string;
  defaultRelation?: WhatIfStepRelationKind;
}

export interface DialogStoreState {
  actionConfirm: ActionConfirmModalState;
  actionConfirmCallback: (() => void | Promise<void>) | null;
  createDoc: CreateDocDialogState;
  createWhatIf: CreateWhatIfDialogState;
  whatIfStep: WhatIfStepDialogState;

  setActionConfirm(
    state: ActionConfirmModalState,
    callback: (() => void | Promise<void>) | null,
  ): void;
  clearActionConfirm(): void;

  openCreateDoc(parentDir?: string): void;
  closeCreateDoc(): void;

  openCreateWhatIf(defaultPivotNodeId?: string): void;
  closeCreateWhatIf(): void;

  openWhatIfStep(input: OpenWhatIfStepDialogInput): void;
  closeWhatIfStep(): void;

  hasOpenDialog(): boolean;
  closeAll(): boolean;
}

const INITIAL_CREATE_DOC: CreateDocDialogState = { open: false, parentDir: "", seq: 0 };
const INITIAL_CREATE_WHATIF: CreateWhatIfDialogState = {
  open: false,
  defaultPivotNodeId: "",
  seq: 0,
};
const INITIAL_WHATIF_STEP: WhatIfStepDialogState = {
  open: false,
  branchId: "",
  editNodeId: "",
  defaultTargetNodeId: "",
  defaultRelation: undefined,
  seq: 0,
};

export const dialogStore = createStore<DialogStoreState>()((set, get) => ({
  actionConfirm: createInitialActionConfirmModalState(),
  actionConfirmCallback: null,
  createDoc: INITIAL_CREATE_DOC,
  createWhatIf: INITIAL_CREATE_WHATIF,
  whatIfStep: INITIAL_WHATIF_STEP,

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

  openCreateDoc: (parentDir = "") =>
    set((prev) => ({
      createDoc: {
        open: true,
        parentDir,
        seq: prev.createDoc.seq + 1,
      },
    })),

  closeCreateDoc: () =>
    set((prev) => (prev.createDoc.open ? { createDoc: { ...prev.createDoc, open: false } } : prev)),

  openCreateWhatIf: (defaultPivotNodeId = "") =>
    set((prev) => ({
      createWhatIf: {
        open: true,
        defaultPivotNodeId,
        seq: prev.createWhatIf.seq + 1,
      },
    })),

  closeCreateWhatIf: () =>
    set((prev) =>
      prev.createWhatIf.open ? { createWhatIf: { ...prev.createWhatIf, open: false } } : prev,
    ),

  openWhatIfStep: (input) =>
    set((prev) => ({
      whatIfStep: {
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

  hasOpenDialog: () => {
    const s = get();
    return s.actionConfirm.isOpen || s.createDoc.open || s.createWhatIf.open || s.whatIfStep.open;
  },

  closeAll: () => {
    const s = get();
    const hadAny =
      s.actionConfirm.isOpen ||
      s.actionConfirmCallback !== null ||
      s.createDoc.open ||
      s.createWhatIf.open ||
      s.whatIfStep.open;
    if (!hadAny) return false;
    set({
      actionConfirm: createInitialActionConfirmModalState(),
      actionConfirmCallback: null,
      createDoc: { ...s.createDoc, open: false },
      createWhatIf: { ...s.createWhatIf, open: false },
      whatIfStep: { ...s.whatIfStep, open: false },
    });
    return true;
  },
}));
