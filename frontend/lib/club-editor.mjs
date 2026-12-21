import {
  CLUBS_BY_CODE,
  validateCustomClubName,
} from "./club-catalog.mjs";
import { findDuplicateActiveClubs } from "./tags-client.mjs";
import { normalizeTagUid } from "./uid.mjs";

/**
 * 依據貼紙現況建立「我的球桿」綁定／更正表單初始狀態：
 * - 未綁定的貼紙不預選任何球桿（selectedClubCode 為空字串），須由使用者明確選擇。
 *
 * @param {string} rawUid
 * @param {any | null | undefined} existingTag
 */
export function createInitialEditorState(rawUid, existingTag) {
  const normalized = normalizeTagUid(rawUid);
  const uid = normalized.ok ? normalized.uid : String(rawUid || "").toUpperCase();

  if (existingTag && (existingTag.status === "active" || existingTag.status === "disabled")) {
    if (existingTag.tag_kind === "penalty") {
      return {
        uid,
        editorMode: "penalty",
        selectedClubCode: "",
        customName: "",
        customCategory: "iron",
        isDirty: false,
        pendingDuplicate: null,
        scanGuardNotice: null,
      };
    }
    if (existingTag.club_code && CLUBS_BY_CODE[existingTag.club_code]) {
      return {
        uid,
        editorMode: "builtin",
        selectedClubCode: existingTag.club_code,
        customName: "",
        customCategory: "iron",
        isDirty: false,
        pendingDuplicate: null,
        scanGuardNotice: null,
      };
    }
    return {
      uid,
      editorMode: "custom",
      selectedClubCode: "",
      customName: existingTag.display_name ?? "",
      customCategory: existingTag.club_category ?? "iron",
      isDirty: false,
      pendingDuplicate: null,
      scanGuardNotice: null,
    };
  }

  return {
    uid,
    editorMode: "builtin",
    selectedClubCode: "",
    customName: "",
    customCategory: "iron",
    isDirty: false,
    pendingDuplicate: null,
    scanGuardNotice: null,
  };
}

/**
 * 在綁定模式中感應到貼紙時決定表單狀態轉移：
 * 1. 表單已開啟且再次感應同一張貼紙：保留全部輸入與停用詢問，絕不重設。
 * 2. 表單有未儲存變更或正在儲存中感應另一張貼紙：不取代目前表單，提示先儲存或關閉。
 * 3. 其餘情況：為新貼紙開啟初始表單。
 *
 * @param {{
 *   currentEditor: any | null,
 *   scannedUid: string,
 *   saving: boolean,
 *   tags: readonly any[],
 * }} params
 */
export function handleScannedTagInEditor({ currentEditor, scannedUid, saving, tags }) {
  const normalized = normalizeTagUid(scannedUid);
  if (!normalized.ok) {
    return { action: "ignore", editor: currentEditor };
  }
  const uid = normalized.uid;

  if (currentEditor) {
    if (String(currentEditor.uid).toUpperCase() === uid) {
      return { action: "keep", editor: currentEditor };
    }
    const hasUnsavedWork =
      Boolean(currentEditor.isDirty) || Boolean(currentEditor.pendingDuplicate);
    if (saving || hasUnsavedWork) {
      return {
        action: "blocked",
        editor: {
          ...currentEditor,
          scanGuardNotice: `感應到另一張貼紙 ${uid}，請先儲存或關閉目前表單後再切換。`,
        },
      };
    }
  }

  const existing = Array.isArray(tags)
    ? tags.find((item) => String(item?.tag_uid || "").toUpperCase() === uid)
    : null;
  return {
    action: "open",
    editor: createInitialEditorState(uid, existing),
  };
}

/**
 * 送出前驗證表單內容（未綁定未選球桿時拒絕送出）。
 *
 * @param {any} editor
 */
export function validateEditorSubmission(editor) {
  if (!editor || !editor.uid) {
    return { ok: false, message: "請先選擇或感應貼紙。" };
  }
  if (editor.editorMode === "unbind") {
    return {
      ok: true,
      payloadBase: { binding_type: "unbind" },
      displayName: null,
    };
  }
  if (editor.editorMode === "penalty") {
    return {
      ok: true,
      payloadBase: { binding_type: "penalty" },
      displayName: "罰桿貼紙",
    };
  }
  if (editor.editorMode === "builtin") {
    const club = editor.selectedClubCode ? CLUBS_BY_CODE[editor.selectedClubCode] : null;
    if (!club) {
      return { ok: false, message: "請先選擇球桿。" };
    }
    return {
      ok: true,
      payloadBase: { binding_type: "club", club_code: club.code },
      displayName: club.name,
    };
  }
  const checked = validateCustomClubName(editor.customName);
  if (!checked.ok) {
    return { ok: false, message: checked.message };
  }
  return {
    ok: true,
    payloadBase: {
      binding_type: "club",
      custom_name: checked.name,
      club_category: editor.customCategory,
    },
    displayName: checked.name,
  };
}

/**
 * 判斷是否應顯示同名活躍球桿詢問：
 * 更正已停用貼紙時只改名稱並維持停用，不詢問同名貼紙。
 *
 * @param {{
 *   editingExisting: any | null | undefined,
 *   editorMode: string,
 *   tags: readonly any[],
 *   targetUid: string,
 *   displayName: string | null,
 * }} params
 */
export function findDuplicateClubsForEditor({
  editingExisting,
  editorMode,
  tags,
  targetUid,
  displayName,
}) {
  if (editingExisting?.status === "disabled") {
    return [];
  }
  if ((editorMode !== "builtin" && editorMode !== "custom") || !displayName) {
    return [];
  }
  return findDuplicateActiveClubs(tags, { targetUid, displayName });
}
