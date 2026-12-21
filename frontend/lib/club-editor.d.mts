import type { ClubCategory } from "./club-catalog.mjs";
import type { ServerTagItem } from "./tags-client.mjs";

export type EditorMode = "builtin" | "custom" | "penalty" | "unbind";

export interface PendingDuplicateDialog {
  targetUid: string;
  displayName: string;
  payloadBase: Record<string, unknown>;
  duplicateTags: ServerTagItem[];
}

export interface ClubEditorState {
  uid: string;
  editorMode: EditorMode;
  selectedClubCode: string;
  customName: string;
  customCategory: ClubCategory;
  isDirty: boolean;
  pendingDuplicate: PendingDuplicateDialog | null;
  scanGuardNotice: string | null;
}

export declare function createInitialEditorState(
  rawUid: string,
  existingTag?: ServerTagItem | null,
): ClubEditorState;

export declare function handleScannedTagInEditor(params: {
  currentEditor: ClubEditorState | null;
  scannedUid: string;
  saving: boolean;
  tags: readonly ServerTagItem[];
}): {
  action: "ignore" | "keep" | "blocked" | "open";
  editor: ClubEditorState | null;
};

export declare function validateEditorSubmission(
  editor: ClubEditorState | null,
):
  | { ok: true; payloadBase: Record<string, unknown>; displayName: string | null }
  | { ok: false; message: string };

export declare function findDuplicateClubsForEditor(params: {
  editingExisting?: ServerTagItem | null;
  editorMode: EditorMode;
  tags: readonly ServerTagItem[];
  targetUid: string;
  displayName: string | null;
}): ServerTagItem[];
