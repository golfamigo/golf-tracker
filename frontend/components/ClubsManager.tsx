"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { BindTagScanner, type BindScannerState } from "../lib/bind-scanner.mjs";
import {
  BUILTIN_CLUBS,
  CATEGORY_LABELS,
  CLUB_CATEGORIES,
  MAX_CUSTOM_CLUB_NAME_LENGTH,
  PENALTY_DISPLAY_NAME,
  type ClubCategory,
} from "../lib/club-catalog.mjs";
import {
  createInitialEditorState,
  findDuplicateClubsForEditor,
  handleScannedTagInEditor,
  validateEditorSubmission,
  type ClubEditorState,
  type EditorMode,
} from "../lib/club-editor.mjs";
import { createIndexedDbTagCache, type TagBindingsCache } from "../lib/storage.mjs";
import {
  deactivateTag,
  fetchTagsList,
  reactivateTag,
  saveTagBinding,
  TAGS_TIMEOUT_MS,
  type ServerTagItem,
} from "../lib/tags-client.mjs";
import type { NdefReaderLike } from "../lib/tap-controller.mjs";
import { fetchWithTimeout, LOGIN_TIMEOUT_MS } from "../lib/uploader.mjs";
import LangToggle from "./LangToggle";
import { useLang } from "./useLang";

type NdefReaderConstructor = new () => NdefReaderLike;
type PageAuthState = "loading" | "authenticated" | "unauthenticated" | "error";

const INITIAL_SCANNER_STATE: BindScannerState = {
  status: "idle",
  lastScannedUid: null,
  error: null,
};

export default function ClubsManager() {
  const { t } = useLang();
  const [authState, setAuthState] = useState<PageAuthState>("loading");
  const [tags, setTags] = useState<ServerTagItem[]>([]);
  const [pageError, setPageError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const [password, setPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [scannerState, setScannerState] = useState<BindScannerState>(INITIAL_SCANNER_STATE);
  const scannerRef = useRef<BindTagScanner | null>(null);
  const tagCacheRef = useRef<TagBindingsCache | null>(null);
  const activeFetchRef = useRef<AbortController | null>(null);
  const fetchSeqRef = useRef(0);

  // 綁定／更正表單狀態（透過 club-editor.mjs 保護未儲存內容與儲存中狀態）
  const [editor, setEditor] = useState<ClubEditorState | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [lastFailedAction, setLastFailedAction] = useState<(() => Promise<void>) | null>(null);

  const tagsRef = useRef<ServerTagItem[]>([]);
  tagsRef.current = tags;
  const editorRef = useRef<ClubEditorState | null>(null);
  editorRef.current = editor;
  const savingRef = useRef(false);
  savingRef.current = saving;

  const openEditorManually = useCallback((rawUid: string, currentTags?: ServerTagItem[]) => {
    if (savingRef.current) {
      return;
    }
    const list = currentTags ?? tagsRef.current;
    const existing = list.find(
      (item) => item.tag_uid.toUpperCase() === String(rawUid || "").toUpperCase(),
    );
    setEditor(createInitialEditorState(rawUid, existing));
    setFormError(null);
    setLastFailedAction(null);
  }, []);

  const handleTagScanned = useCallback((scannedUid: string) => {
    const decision = handleScannedTagInEditor({
      currentEditor: editorRef.current,
      scannedUid,
      saving: savingRef.current,
      tags: tagsRef.current,
    });
    if (decision.action === "keep" || decision.action === "ignore") {
      return;
    }
    setEditor(decision.editor);
    if (decision.action === "open") {
      setFormError(null);
      setLastFailedAction(null);
    }
  }, []);

  const syncLocalCache = useCallback(async (latestTags: ServerTagItem[]) => {
    if (!tagCacheRef.current) {
      return;
    }
    try {
      await tagCacheRef.current.saveTagBindings(latestTags);
    } catch {
      // Cache persistence failure must not break online club management.
    }
  }, []);

  const loadTags = useCallback(
    async (options?: { selectInitialUid?: string | null }) => {
      const reqId = fetchSeqRef.current + 1;
      fetchSeqRef.current = reqId;
      if (activeFetchRef.current) {
        try {
          activeFetchRef.current.abort();
        } catch {
          // Ignore superseded abort errors.
        }
      }
      const controller = new AbortController();
      activeFetchRef.current = controller;

      setPageError(null);
      setAuthState((prev) => (prev === "authenticated" ? "authenticated" : "loading"));

      try {
        const result = await fetchTagsList({
          fetchImpl: fetch,
          timeoutMs: TAGS_TIMEOUT_MS,
          controller,
        });
        if (fetchSeqRef.current !== reqId) {
          return;
        }
        if (result.kind === "unauthenticated") {
          setTags([]);
          setAuthState("unauthenticated");
          return;
        }
        if (result.kind !== "ok") {
          setPageError(result.message);
          setAuthState((prev) => (prev === "authenticated" ? "authenticated" : "error"));
          return;
        }
        setTags(result.tags);
        setAuthState("authenticated");
        void syncLocalCache(result.tags);

        if (options?.selectInitialUid) {
          openEditorManually(options.selectInitialUid, result.tags);
        }
      } finally {
        if (activeFetchRef.current === controller) {
          activeFetchRef.current = null;
        }
      }
    },
    [openEditorManually, syncLocalCache],
  );

  useEffect(() => {
    tagCacheRef.current = createIndexedDbTagCache(window.indexedDB);

    const win = window as Window & { NDEFReader?: NdefReaderConstructor };
    const scanner = new BindTagScanner({
      isSecureContext: window.isSecureContext,
      createNdefReader: () => {
        if (typeof win.NDEFReader !== "function") {
          return null;
        }
        return new win.NDEFReader();
      },
      onTagDetected: (uid) => {
        handleTagScanned(uid);
      },
      onStateChange: (next) => {
        setScannerState(next);
      },
    });
    scannerRef.current = scanner;

    const params = new URLSearchParams(window.location.search);
    const initialTag = params.get("tag");
    void loadTags({ selectInitialUid: initialTag });

    const stopOnLeave = () => {
      scanner.stop();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        scanner.stop();
      }
    };

    window.addEventListener("pagehide", stopOnLeave);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      fetchSeqRef.current += 1;
      if (activeFetchRef.current) {
        try {
          activeFetchRef.current.abort();
        } catch {
          // Ignore unmount abort errors.
        }
        activeFetchRef.current = null;
      }
      window.removeEventListener("pagehide", stopOnLeave);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      scanner.destroy();
      scannerRef.current = null;
    };
  }, [handleTagScanned, loadTags]);

  const handleLogin = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!password) {
      setLoginError("請輸入登入密碼。");
      return;
    }
    setLoginBusy(true);
    setLoginError(null);
    try {
      const response = await fetchWithTimeout(
        fetch,
        "/api/v1/auth/login",
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        },
        { timeoutMs: LOGIN_TIMEOUT_MS },
      );
      if (response.status === 200) {
        setPassword("");
        const params = new URLSearchParams(window.location.search);
        await loadTags({ selectInitialUid: params.get("tag") });
        return;
      }
      if (response.status === 401) {
        setLoginError("密碼不正確，請重新輸入。");
        return;
      }
      if (response.status === 429) {
        setLoginError("登入嘗試次數過多，請稍後再試。");
        return;
      }
      setLoginError("登入服務暫時無法使用。");
    } catch (error) {
      const isTimeout =
        typeof error === "object" &&
        error !== null &&
        "name" in error &&
        error.name === "TimeoutError";
      setLoginError(isTimeout ? "登入連線逾時，請稍後再試。" : "無法連線至伺服器，請稍後再試。");
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    scannerRef.current?.stop();
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Ignore logout network error.
    }
    setTags([]);
    setEditor(null);
    setAuthState("unauthenticated");
  };

  const executeSave = async (
    targetUid: string,
    payload: Record<string, unknown>,
    successLabel: string,
  ) => {
    setSaving(true);
    savingRef.current = true;
    setFormError(null);
    setNotice(null);
    setLastFailedAction(null);
    try {
      const result = await saveTagBinding({
        tagUid: targetUid,
        payload,
        fetchImpl: fetch,
        timeoutMs: TAGS_TIMEOUT_MS,
      });
      if (result.kind === "unauthenticated") {
        setAuthState("unauthenticated");
        return;
      }
      if (result.kind !== "ok") {
        setFormError(result.message);
        setLastFailedAction(() => () => executeSave(targetUid, payload, successLabel));
        return;
      }
      if (editorRef.current?.uid === targetUid) {
        setEditor(null);
      }
      setNotice({ kind: "success", text: successLabel });
      await loadTags();
    } finally {
      setSaving(false);
      savingRef.current = false;
    }
  };

  const handleFormSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editor || saving) {
      return;
    }
    setFormError(null);
    setNotice(null);

    const validated = validateEditorSubmission(editor);
    if (!validated.ok) {
      setFormError(validated.message);
      return;
    }

    const editingExisting = tags.find(
      (t) => t.tag_uid.toUpperCase() === editor.uid.toUpperCase(),
    );
    const isDisabledCorrection =
      editingExisting?.status === "disabled" && editor.editorMode !== "unbind";

    if (editor.editorMode === "unbind") {
      await executeSave(
        editor.uid,
        validated.payloadBase,
        `已解除貼紙 ${editor.uid} 的綁定。`,
      );
      return;
    }

    const duplicates = findDuplicateClubsForEditor({
      editingExisting,
      editorMode: editor.editorMode,
      tags,
      targetUid: editor.uid,
      displayName: validated.displayName,
    });
    if (duplicates.length > 0 && validated.displayName) {
      setEditor((prev) =>
        prev
          ? {
              ...prev,
              isDirty: true,
              pendingDuplicate: {
                targetUid: prev.uid,
                displayName: validated.displayName!,
                payloadBase: validated.payloadBase,
                duplicateTags: duplicates,
              },
            }
          : null,
      );
      return;
    }

    const successText = isDisabledCorrection
      ? `已更正貼紙 ${editor.uid} 為「${validated.displayName}」（仍為已停用狀態，按「恢復」才會重新使用）。`
      : `已將貼紙 ${editor.uid} 綁定為「${validated.displayName}」。`;

    await executeSave(editor.uid, validated.payloadBase, successText);
  };

  const handleDeactivate = async (tag: ServerTagItem) => {
    setBusyUid(tag.tag_uid);
    setNotice(null);
    setLastFailedAction(null);
    try {
      const result = await deactivateTag({
        tagUid: tag.tag_uid,
        fetchImpl: fetch,
        timeoutMs: TAGS_TIMEOUT_MS,
      });
      if (result.kind === "unauthenticated") {
        setAuthState("unauthenticated");
        return;
      }
      if (result.kind !== "ok") {
        setNotice({ kind: "error", text: result.message });
        setLastFailedAction(() => () => handleDeactivate(tag));
        return;
      }
      setNotice({
        kind: "success",
        text: `已停用「${tag.display_name ?? tag.tag_uid}」，舊紀錄名稱維持不變。`,
      });
      await loadTags();
    } finally {
      setBusyUid(null);
    }
  };

  const handleReactivate = async (tag: ServerTagItem) => {
    setBusyUid(tag.tag_uid);
    setNotice(null);
    setLastFailedAction(null);
    try {
      const result = await reactivateTag({
        tagUid: tag.tag_uid,
        fetchImpl: fetch,
        timeoutMs: TAGS_TIMEOUT_MS,
      });
      if (result.kind === "unauthenticated") {
        setAuthState("unauthenticated");
        return;
      }
      if (result.kind !== "ok") {
        setNotice({ kind: "error", text: result.message });
        setLastFailedAction(() => () => handleReactivate(tag));
        return;
      }
      setNotice({
        kind: "success",
        text: `已恢復「${tag.display_name ?? tag.tag_uid}」，刷到時不再顯示停用提醒。`,
      });
      await loadTags();
    } finally {
      setBusyUid(null);
    }
  };

  const updateEditorMode = (nextMode: EditorMode) => {
    setFormError(null);
    setEditor((prev) =>
      prev
        ? {
            ...prev,
            editorMode: nextMode,
            isDirty: true,
            pendingDuplicate: null,
            scanGuardNotice: null,
          }
        : null,
    );
  };

  const activeTags = tags.filter((t) => t.status === "active");
  const unboundTags = tags.filter((t) => t.status === "unbound");
  const disabledTags = tags.filter((t) => t.status === "disabled");
  const editingExisting = editor
    ? tags.find((t) => t.tag_uid.toUpperCase() === editor.uid.toUpperCase())
    : null;
  const isBindScanning = scannerState.status === "scanning";
  const isBindStarting = scannerState.status === "starting";

  return (
    <main className="min-h-screen bg-stone-100 text-stone-950">
      <header className="bg-emerald-950 text-white px-5 pt-6 pb-5 shadow-md">
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold tracking-wider text-emerald-300">
              Golf Tracker
            </p>
            <h1 className="text-3xl font-bold tracking-tight mt-0.5">{t("我的球桿")}</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <LangToggle />
            <Link
              href="/"
              className="px-4 py-2 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-sm font-bold"
            >
              {t("← 回到刷標籤頁")}
            </Link>
            <Link
              href="/scorecard"
              className="px-4 py-2 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-sm font-bold"
            >
              {t("成績")}
            </Link>
            <Link
              href="/map"
              className="px-4 py-2 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-sm font-bold"
            >
              {t("衛星地圖")}
            </Link>
            <Link
              href="/events"
              className="px-4 py-2 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-sm font-bold"
            >
              {t("查看事件清單")}
            </Link>
            {authState === "authenticated" && (
              <button
                type="button"
                onClick={handleLogout}
                className="px-4 py-2 rounded-xl bg-emerald-900 border border-emerald-700 text-emerald-100 text-sm font-semibold cursor-pointer"
              >
                {t("登出")}
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="max-w-3xl mx-auto px-4 py-6 space-y-5">
        {authState === "loading" && (
          <div className="bg-white rounded-2xl p-6 border border-stone-200 text-lg text-stone-700">
            {t("正在載入球桿清單…")}
          </div>
        )}

        {authState === "error" && (
          <section
            role="alert"
            className="bg-white rounded-3xl p-6 shadow-sm border border-red-200 max-w-md mx-auto space-y-4"
          >
            <h2 className="text-2xl font-bold text-red-900">{t("無法載入我的球桿")}</h2>
            <p className="text-base text-stone-700">
              {t(pageError ?? "綁定與管理球桿需要網路連線，請檢查網路狀態後重試。")}
            </p>
            <button
              type="button"
              onClick={() => void loadTags()}
              className="w-full min-h-[52px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-lg font-bold cursor-pointer"
            >
              {t("重新嘗試")}
            </button>
          </section>
        )}

        {authState === "unauthenticated" && (
          <section className="bg-white rounded-3xl p-6 shadow-sm border border-stone-200 max-w-md mx-auto space-y-4">
            <h2 className="text-2xl font-bold text-stone-950">{t("請先登入")}</h2>
            <p className="text-base text-stone-700">
              {t("管理與綁定球桿貼紙需使用網頁密碼登入。")}
            </p>
            <form onSubmit={handleLogin} className="space-y-3">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("請輸入網頁登入密碼")}
                autoComplete="current-password"
                aria-label={t("網頁登入密碼")}
                className="w-full rounded-xl border border-stone-300 px-4 py-3 text-lg bg-stone-50"
              />
              <button
                type="submit"
                disabled={loginBusy}
                className="w-full min-h-[52px] rounded-xl bg-emerald-700 text-white text-lg font-bold cursor-pointer disabled:opacity-60"
              >
                {loginBusy ? t("登入中…") : t("登入管理球桿")}
              </button>
              {loginError && (
                <p className="text-sm font-semibold text-red-700" role="alert">
                  {t(loginError)}
                </p>
              )}
            </form>
          </section>
        )}

        {authState === "authenticated" && (
          <>
            {/* 感應貼紙來綁定模式（與刷卡記錄完全隔離） */}
            <section
              aria-label={t("感應貼紙綁定模式")}
              className="bg-white rounded-3xl p-5 shadow-sm border border-stone-200 space-y-3"
            >
              {!isBindScanning ? (
                <button
                  type="button"
                  onClick={() => void scannerRef.current?.start()}
                  disabled={isBindStarting}
                  className="w-full min-h-[60px] rounded-2xl bg-sky-700 hover:bg-sky-800 active:bg-sky-900 disabled:bg-sky-600/70 text-white text-xl font-bold shadow-sm cursor-pointer"
                >
                  {isBindStarting ? t("正在啟動綁定感應…") : t("感應貼紙來綁定")}
                </button>
              ) : (
                <div className="space-y-3">
                  <div
                    role="status"
                    className="rounded-2xl bg-amber-100 border-2 border-amber-500 px-4 py-4 text-amber-950"
                  >
                    <p className="text-xl font-extrabold">{t("綁定模式，不會記錄擊球")}</p>
                    <p className="text-sm font-semibold mt-1">
                      {t("手機背面輕碰 NFC 貼紙即可自動帶入並選擇球桿名稱；離開本頁會自動停止感應。")}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => scannerRef.current?.stop()}
                    className="w-full min-h-[48px] rounded-xl bg-stone-200 hover:bg-stone-300 text-stone-900 text-base font-bold cursor-pointer"
                  >
                    {t("停止綁定感應")}
                  </button>
                </div>
              )}

              {scannerState.error && (
                <div
                  role="alert"
                  className="rounded-2xl bg-red-50 border border-red-300 p-3.5 text-red-950"
                >
                  <p className="font-bold text-base">{t(scannerState.error.title)}</p>
                  <p className="text-sm mt-0.5">{t(scannerState.error.detail)}</p>
                </div>
              )}
            </section>

            {pageError && (
              <div
                role="alert"
                className="rounded-2xl bg-red-50 border border-red-300 p-4 text-red-900 font-semibold flex flex-wrap items-center justify-between gap-3"
              >
                <span>{t(pageError)}</span>
                <button
                  type="button"
                  onClick={() => void loadTags()}
                  className="px-4 py-1.5 rounded-xl bg-red-700 text-white text-sm font-bold cursor-pointer"
                >
                  {t("重試")}
                </button>
              </div>
            )}

            {notice && (
              <div
                role={notice.kind === "error" ? "alert" : "status"}
                className={`rounded-2xl p-4 border-2 font-semibold flex flex-wrap items-center justify-between gap-3 ${
                  notice.kind === "success"
                    ? "bg-emerald-50 border-emerald-500 text-emerald-950"
                    : "bg-red-50 border-red-500 text-red-950"
                }`}
              >
                <span>{t(notice.text)}</span>
                {notice.kind === "error" && lastFailedAction && (
                  <button
                    type="button"
                    onClick={() => void lastFailedAction()}
                    className="px-4 py-1.5 rounded-xl bg-red-700 text-white text-sm font-bold cursor-pointer"
                  >
                    {t("重試")}
                  </button>
                )}
              </div>
            )}

            {/* 綁定／更正表單 */}
            {editor && (
              <section
                aria-label={t("設定貼紙綁定")}
                className="bg-white rounded-3xl p-5 shadow-md border-2 border-sky-600 space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-xl font-extrabold text-stone-950">
                      {editingExisting && editingExisting.status !== "unbound"
                        ? t("更正貼紙綁定")
                        : t("綁定貼紙")}
                    </h2>
                    <p className="font-mono text-xs text-stone-600 mt-0.5 break-all">
                      {t("貼紙號碼：{uid}", { uid: editor.uid })}
                      {editingExisting?.display_name
                        ? editingExisting.status === "disabled"
                          ? t("（目前：{name}・已停用）", { name: t(editingExisting.display_name) })
                          : t("（目前：{name}）", { name: t(editingExisting.display_name) })
                        : t("（未綁定）")}
                    </p>
                    {editingExisting?.status === "disabled" && (
                      <p className="text-xs font-semibold text-amber-900 mt-1">
                        {t("更正僅修改名稱與分類，貼紙維持已停用；如需重新使用請按「恢復」。")}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setEditor(null);
                      setFormError(null);
                      setLastFailedAction(null);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-stone-100 text-stone-700 text-sm font-bold cursor-pointer disabled:opacity-50"
                  >
                    {t("關閉")}
                  </button>
                </div>

                {editor.scanGuardNotice && (
                  <div
                    role="status"
                    className="rounded-xl bg-sky-50 border border-sky-300 p-3 text-sm font-semibold text-sky-950"
                  >
                    {t(editor.scanGuardNotice)}
                  </div>
                )}

                <form onSubmit={handleFormSubmit} className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => updateEditorMode("builtin")}
                      className={`py-2.5 px-3 rounded-xl text-sm font-bold border-2 cursor-pointer ${
                        editor.editorMode === "builtin"
                          ? "bg-emerald-700 text-white border-emerald-700"
                          : "bg-stone-50 text-stone-800 border-stone-300"
                      }`}
                    >
                      {t("內建球桿")}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => updateEditorMode("custom")}
                      className={`py-2.5 px-3 rounded-xl text-sm font-bold border-2 cursor-pointer ${
                        editor.editorMode === "custom"
                          ? "bg-emerald-700 text-white border-emerald-700"
                          : "bg-stone-50 text-stone-800 border-stone-300"
                      }`}
                    >
                      {t("自訂名稱")}
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => updateEditorMode("penalty")}
                      className={`py-2.5 px-3 rounded-xl text-sm font-bold border-2 cursor-pointer ${
                        editor.editorMode === "penalty"
                          ? "bg-rose-700 text-white border-rose-700"
                          : "bg-stone-50 text-stone-800 border-stone-300"
                      }`}
                    >
                      {t("⚑ 罰桿貼紙")}
                    </button>
                    {editingExisting && editingExisting.status !== "unbound" && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => updateEditorMode("unbind")}
                        className={`py-2.5 px-3 rounded-xl text-sm font-bold border-2 cursor-pointer ${
                          editor.editorMode === "unbind"
                            ? "bg-stone-800 text-white border-stone-800"
                            : "bg-stone-50 text-stone-800 border-stone-300"
                        }`}
                      >
                        {t("解除綁定")}
                      </button>
                    )}
                  </div>

                  {editor.editorMode === "builtin" && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="builtin-club-select"
                        className="block text-sm font-bold text-stone-800"
                      >
                        {t("選擇內建球桿")}
                      </label>
                      <select
                        id="builtin-club-select"
                        disabled={saving}
                        value={editor.selectedClubCode}
                        onChange={(e) => {
                          const nextCode = e.target.value;
                          setFormError(null);
                          setEditor((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  selectedClubCode: nextCode,
                                  isDirty: true,
                                  pendingDuplicate: null,
                                }
                              : null,
                          );
                        }}
                        className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-3 text-lg font-semibold"
                      >
                        <option value="">{t("請選擇球桿…")}</option>
                        {BUILTIN_CLUBS.map((club) => (
                          <option key={club.code} value={club.code}>
                            {t("{club}（{category}）#column", { club: t(club.name), category: t(CATEGORY_LABELS[club.category]) })}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {editor.editorMode === "custom" && (
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="custom-club-name"
                          className="block text-sm font-bold text-stone-800"
                        >
                          {t("自訂球桿名稱（1～{n} 字）", { n: MAX_CUSTOM_CLUB_NAME_LENGTH })}
                        </label>
                        <input
                          id="custom-club-name"
                          type="text"
                          disabled={saving}
                          value={editor.customName}
                          onChange={(e) => {
                            const nextName = e.target.value;
                            setFormError(null);
                            setEditor((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    customName: nextName,
                                    isDirty: true,
                                    pendingDuplicate: null,
                                  }
                                : null,
                            );
                          }}
                          maxLength={MAX_CUSTOM_CLUB_NAME_LENGTH}
                          placeholder={t("例如：52 度挖起桿、小雞腿")}
                          className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-3 text-lg"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label
                          htmlFor="custom-club-category"
                          className="block text-sm font-bold text-stone-800"
                        >
                          {t("球桿分類（必填）")}
                        </label>
                        <select
                          id="custom-club-category"
                          disabled={saving}
                          value={editor.customCategory}
                          onChange={(e) => {
                            const nextCat = e.target.value as ClubCategory;
                            setFormError(null);
                            setEditor((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    customCategory: nextCat,
                                    isDirty: true,
                                    pendingDuplicate: null,
                                  }
                                : null,
                            );
                          }}
                          className="w-full rounded-xl border border-stone-300 bg-stone-50 px-3.5 py-3 text-lg font-semibold"
                        >
                          {CLUB_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {t(CATEGORY_LABELS[cat])}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  {editor.editorMode === "penalty" && (
                    <p className="text-sm text-rose-900 bg-rose-50 border border-rose-200 rounded-xl p-3 font-medium">
                      {t("將此貼紙標記為「{name}」，在刷卡頁與事件清單會以不同圖示顯示（目前僅顯示標記，不自動計分）。", { name: t(PENALTY_DISPLAY_NAME) })}
                    </p>
                  )}

                  {editor.editorMode === "unbind" && (
                    <p className="text-sm text-stone-700 bg-stone-100 border border-stone-300 rounded-xl p-3 font-medium">
                      {t("解除綁定後，原始擊球紀錄仍會完整保留，僅不再顯示球桿名稱（改顯示「未綁定」）。")}
                    </p>
                  )}

                  {formError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-red-50 border border-red-300 p-3 text-sm font-bold text-red-900 flex flex-wrap items-center justify-between gap-2"
                    >
                      <span>{t(formError)}</span>
                      {lastFailedAction && (
                        <button
                          type="button"
                          onClick={() => void lastFailedAction()}
                          disabled={saving}
                          className="px-3 py-1 rounded-lg bg-red-700 text-white text-xs font-bold cursor-pointer"
                        >
                          {t("重試")}
                        </button>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2.5">
                    <button
                      type="submit"
                      disabled={
                        saving ||
                        (editor.editorMode === "builtin" && !editor.selectedClubCode)
                      }
                      className="flex-1 min-h-[52px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-lg font-bold cursor-pointer disabled:opacity-60"
                    >
                      {saving ? t("儲存中…") : t("儲存設定")}
                    </button>
                  </div>
                </form>

                {/* 同名球桿重複確認對話框 */}
                {editor.pendingDuplicate && (
                  <div
                    role="dialog"
                    aria-label={t("同名球桿確認")}
                    className="rounded-2xl bg-amber-50 border-2 border-amber-500 p-4 space-y-3"
                  >
                    <p className="text-lg font-extrabold text-amber-950">
                      {t("「{name}」已有使用中的貼紙", { name: t(editor.pendingDuplicate.displayName) })}
                    </p>
                    <p className="text-sm text-amber-900 leading-relaxed">
                      {t("目前使用中貼紙：{list}。請問您換了新球桿要停用舊貼紙，還是兩張貼紙都要繼續使用？", { list: editor.pendingDuplicate.duplicateTags.map((d) => d.tag_uid).join(", ") })}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          const dup = editor.pendingDuplicate;
                          if (!dup) return;
                          void executeSave(
                            dup.targetUid,
                            {
                              ...dup.payloadBase,
                              deactivate_tag_uids: dup.duplicateTags.map((d) => d.tag_uid),
                            },
                            `已將新貼紙綁定為「${dup.displayName}」，並停用舊貼紙（舊紀錄名稱不變）。`,
                          );
                        }}
                        className="min-h-[48px] px-3 py-2 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
                      >
                        {t("停用舊貼紙")}
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => {
                          const dup = editor.pendingDuplicate;
                          if (!dup) return;
                          void executeSave(
                            dup.targetUid,
                            dup.payloadBase,
                            `已將貼紙綁定為「${dup.displayName}」（保留舊貼紙，兩張都用）。`,
                          );
                        }}
                        className="min-h-[48px] px-3 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
                      >
                        {t("兩張都用")}
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() =>
                          setEditor((prev) =>
                            prev ? { ...prev, pendingDuplicate: null } : null,
                          )
                        }
                        className="min-h-[48px] px-3 py-2 rounded-xl bg-white border border-stone-300 text-stone-800 text-sm font-bold cursor-pointer"
                      >
                        {t("取消")}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}

            <div className="flex items-center justify-between px-1">
              <p className="text-sm font-semibold text-stone-600">
                {t("使用中 {a} 張・未綁定 {u} 張・已停用 {d} 張", { a: activeTags.length, u: unboundTags.length, d: disabledTags.length })}
              </p>
              <button
                type="button"
                onClick={() => void loadTags()}
                className="px-3.5 py-1.5 rounded-xl bg-white border border-stone-300 text-stone-800 text-sm font-bold cursor-pointer"
              >
                {t("重新整理")}
              </button>
            </div>

            {/* 區一：使用中 */}
            <section aria-label={t("使用中貼紙")} className="space-y-2.5">
              <h2 className="text-xl font-extrabold text-stone-950 px-1">
                {t("使用中（{n}）", { n: activeTags.length })}
              </h2>
              {activeTags.length === 0 ? (
                <div className="bg-white rounded-2xl p-5 border border-stone-200 text-base text-stone-600">
                  {t("還沒有使用中的球桿貼紙。點擊上方「感應貼紙來綁定」或從下方「未綁定」選擇貼紙開始綁定。")}
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {activeTags.map((tag) => {
                    const isPenalty = tag.tag_kind === "penalty";
                    return (
                      <li
                        key={tag.tag_uid}
                        className={`bg-white rounded-2xl p-4 shadow-sm border flex flex-wrap items-center justify-between gap-3 ${
                          isPenalty ? "border-rose-200" : "border-stone-200"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              aria-hidden="true"
                              className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-sm font-bold ${
                                isPenalty ? "bg-rose-600 text-white" : "bg-emerald-700 text-white"
                              }`}
                            >
                              {isPenalty ? "⚑" : "⛳"}
                            </span>
                            <span className="text-xl font-extrabold text-stone-950 break-all">
                              {t(tag.display_name ?? "")}
                            </span>
                            {tag.club_category && (
                              <span className="text-xs font-bold bg-stone-100 text-stone-700 px-2 py-0.5 rounded-full">
                                {t(CATEGORY_LABELS[tag.club_category])}
                              </span>
                            )}
                            <span className="text-xs font-semibold text-emerald-900 bg-emerald-50 px-2 py-0.5 rounded-full">
                              {t("{n} 筆紀錄", { n: tag.event_count })}
                            </span>
                          </div>
                          <p className="font-mono text-xs text-stone-500 mt-1 break-all">
                            {tag.tag_uid}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditorManually(tag.tag_uid)}
                            className="px-3.5 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-900 text-sm font-bold cursor-pointer"
                          >
                            {t("更正")}
                          </button>
                          <button
                            type="button"
                            disabled={busyUid === tag.tag_uid}
                            onClick={() => void handleDeactivate(tag)}
                            className="px-3.5 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-sm font-bold cursor-pointer disabled:opacity-60"
                          >
                            {busyUid === tag.tag_uid ? t("處理中…") : t("停用")}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* 區二：未綁定 */}
            <section aria-label={t("未綁定貼紙")} className="space-y-2.5">
              <h2 className="text-xl font-extrabold text-stone-950 px-1">
                {t("未綁定（{n}）", { n: unboundTags.length })}
              </h2>
              {unboundTags.length === 0 ? (
                <div className="bg-white rounded-2xl p-5 border border-stone-200 text-base text-stone-600">
                  {t("目前沒有尚未綁定的貼紙。")}
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {unboundTags.map((tag) => (
                    <li
                      key={tag.tag_uid}
                      className="bg-white rounded-2xl p-4 shadow-sm border border-stone-200 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-lg font-bold text-stone-700">{t("未綁定貼紙")}</span>
                          <span className="text-xs font-semibold text-stone-700 bg-stone-100 px-2 py-0.5 rounded-full">
                            {t("{n} 筆紀錄", { n: tag.event_count })}
                          </span>
                        </div>
                        <p className="font-mono text-sm text-stone-700 mt-1 break-all">
                          {tag.tag_uid}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => openEditorManually(tag.tag_uid)}
                        className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer shrink-0"
                      >
                        {t("立即綁定")}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* 區三：已停用 */}
            <section aria-label={t("已停用貼紙")} className="space-y-2.5 pb-8">
              <h2 className="text-xl font-extrabold text-stone-950 px-1">
                {t("已停用（{n}）", { n: disabledTags.length })}
              </h2>
              {disabledTags.length === 0 ? (
                <div className="bg-white rounded-2xl p-5 border border-stone-200 text-base text-stone-600">
                  {t("目前沒有已停用的貼紙。")}
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {disabledTags.map((tag) => (
                    <li
                      key={tag.tag_uid}
                      className="bg-stone-50 rounded-2xl p-4 shadow-sm border border-stone-300 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-lg font-extrabold text-stone-800 break-all">
                            {t(tag.display_name ?? "")}
                          </span>
                          <span className="text-xs font-bold bg-amber-200 text-amber-950 px-2 py-0.5 rounded-full">
                            {t("已停用")}
                          </span>
                          <span className="text-xs font-semibold text-stone-700 bg-white px-2 py-0.5 rounded-full border border-stone-200">
                            {t("{n} 筆紀錄", { n: tag.event_count })}
                          </span>
                        </div>
                        <p className="font-mono text-xs text-stone-600 mt-1 break-all">
                          {tag.tag_uid}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyUid === tag.tag_uid}
                          onClick={() => void handleReactivate(tag)}
                          className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer disabled:opacity-60"
                        >
                          {busyUid === tag.tag_uid ? t("處理中…") : t("恢復")}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditorManually(tag.tag_uid)}
                          className="px-3.5 py-2 rounded-xl bg-white border border-stone-300 text-stone-800 text-sm font-bold cursor-pointer"
                        >
                          {t("更正")}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
