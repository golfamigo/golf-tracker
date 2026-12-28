"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  buttonBinding,
  isUndone,
  loadUndoState,
  type UndoState,
} from "../lib/club-buttons.mjs";
import { describeLocationStatus } from "../lib/errors.mjs";
import { formatAccuracyMeters, LocationTracker } from "../lib/location.mjs";
import { createIndexedDbTagCache, createIndexedDbTapStore } from "../lib/storage.mjs";
import { fetchTagsList, resolveTagDisplay } from "../lib/tags-client.mjs";
import {
  TapController,
  type NdefReaderLike,
  type TapControllerState,
} from "../lib/tap-controller.mjs";
import { EventUploader, fetchWithTimeout, LOGIN_TIMEOUT_MS } from "../lib/uploader.mjs";
import ClubPad from "./ClubPad";
import { ensureSession, readAccount, rememberAccount, type Account } from "../lib/anonymous-session.mjs";
import LangToggle from "./LangToggle";
import { useLang } from "./useLang";
import DeleteMyData from "./DeleteMyData";

type NdefReaderConstructor = new () => NdefReaderLike;

const INITIAL_STATE: TapControllerState = {
  status: "idle",
  isLoaded: false,
  loadError: false,
  isBusySaving: false,
  records: [],
  totalCount: 0,
  uploadStates: {},
  tagBindings: {},
  uploadedCount: 0,
  pendingCount: 0,
  failedCount: 0,
  syncStatus: "idle",
  authStatus: "unknown",
  syncNotice: null,
  banner: null,
  locationNotice: null,
};

function formatLocalDateTime(utcIso: string): string {
  const date = new Date(utcIso);
  if (Number.isNaN(date.getTime())) {
    return utcIso;
  }
  return new Intl.DateTimeFormat("zh-TW", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

export default function TapRecorder() {
  const { t } = useLang();
  const controllerRef = useRef<TapController | null>(null);
  const uploaderRef = useRef<EventUploader | null>(null);
  const [state, setState] = useState<TapControllerState>(INITIAL_STATE);
  const [password, setPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [showLoginBox, setShowLoginBox] = useState(false);
  const [undoState, setUndoState] = useState<UndoState>({});
  const [account, setAccount] = useState<Account | null>(null);
  const sessionAttemptsRef = useRef(0);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Service worker registration failure must not block tap recording.
      });
    }

    const win = window as Window & { NDEFReader?: NdefReaderConstructor };
    const store = createIndexedDbTapStore(window.indexedDB);
    const tagCache = createIndexedDbTagCache(window.indexedDB);
    const locationTracker = new LocationTracker({
      geolocation: navigator.geolocation ?? null,
    });
    const uploader = new EventUploader({ store });
    const controller = new TapController({
      store,
      tagCache,
      isSecureContext: window.isSecureContext,
      createNdefReader: () => {
        if (typeof win.NDEFReader !== "function") {
          return null;
        }
        return new win.NDEFReader();
      },
      locationTracker,
      uploader,
      fetchTags: () => fetchTagsList({ fetchImpl: fetch }),
      requestPersistentStorage: async () => {
        if (typeof navigator.storage?.persist !== "function") {
          return false;
        }
        return navigator.storage.persist();
      },
      onStateChange: (nextState) => {
        setState(nextState);
      },
    });

    controllerRef.current = controller;
    uploaderRef.current = uploader;
    void controller.init();
    try {
      setUndoState(loadUndoState(window.localStorage));
    } catch {
      // 讀不到撤銷標記不影響記桿
    }

    const handleOnline = () => {
      void uploader.triggerSync({ abortInFlight: true });
      void controller.refreshTagBindings();
    };
    const triggerSync = () => {
      void uploader.triggerSync();
      void controller.refreshTagBindings();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        controller.resumeManualRecording();
        void uploader.triggerSync();
        void controller.refreshTagBindings();
      }
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("focus", triggerSync);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("focus", triggerSync);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      controller.destroy();
      controllerRef.current = null;
      uploaderRef.current = null;
    };
  }, []);

  const handleStart = () => {
    void controllerRef.current?.startScanning();
  };

  const handleStop = () => {
    controllerRef.current?.stopScanning();
  };

  const handleManualSync = () => {
    void uploaderRef.current?.triggerSync({ abortInFlight: true });
  };

  const handleRetryFailed = (seqs?: number[]) => {
    void uploaderRef.current?.retryFailed(seqs);
  };

  const handleLogin = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!password) {
      setAuthError("請輸入登入密碼。");
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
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
        setShowLoginBox(false);
        rememberAccount(window.localStorage, "owner");
        setAccount("owner");
        await uploaderRef.current?.onLoginSuccess();
        void controllerRef.current?.refreshTagBindings();
        return;
      }
      if (response.status === 401) {
        setAuthError("密碼不正確，請重新輸入。");
        return;
      }
      if (response.status === 429) {
        setAuthError("登入嘗試次數過多，請稍等幾分鐘後再試。");
        return;
      }
      setAuthError("登入服務暫時無法使用，刷標籤紀錄仍會保存在手機。");
    } catch (error) {
      const isTimeout =
        typeof error === "object" &&
        error !== null &&
        "name" in error &&
        error.name === "TimeoutError";
      setAuthError(
        isTimeout
          ? "登入連線逾時，請確認網路訊號後再試（仍可繼續離線刷卡）。"
          : "目前無法連上網路，請恢復連線後再登入（仍可繼續離線刷卡）。",
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Even if offline, clear local UI auth state.
    } finally {
      uploaderRef.current?.onLoggedOut();
      setAuthBusy(false);
    }
  };

  const isScanning = state.status === "scanning";
  const isStarting = state.status === "starting";
  const needsLogin = state.syncStatus === "needs_login";

  // 新手機免登入：開啟頁面時取得匿名帳號，過期時自動續上
  useEffect(() => {
    if (!state.isLoaded || sessionAttemptsRef.current >= 2) return;
    sessionAttemptsRef.current += 1;
    const hasUploaded = Object.values(state.uploadStates).some((s) => s.status === "uploaded");
    let storage: Storage | null = null;
    try {
      storage = window.localStorage;
    } catch {
      return;
    }
    setAccount(readAccount(storage));
    void ensureSession({ storage, hasUploaded }).then((result) => {
      if (!result) return;
      setAccount(result);
      void uploaderRef.current?.onLoginSuccess();
      void controllerRef.current?.refreshTagBindings();
    });
    // 只在載入完成或需要登入時重試，不隨上傳狀態反覆呼叫
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.isLoaded, needsLogin]);

  const shouldShowLoginForm = showLoginBox || (needsLogin && account !== "anon");

  return (
    <main className="min-h-screen bg-stone-100 text-stone-950">
      <header className="bg-emerald-950 text-white px-5 pt-6 pb-5 shadow-md">
        <div className="max-w-lg mx-auto space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold tracking-wider text-emerald-300">
                Golf Tracker
              </p>
              <h1 className="text-3xl font-bold tracking-tight mt-0.5">
                {t("NFC 刷標籤紀錄")}
              </h1>
            </div>
            <div
              className="bg-emerald-900 border border-emerald-700 rounded-2xl px-4 py-2 text-right shrink-0"
              aria-live="polite"
            >
              <p className="text-xs text-emerald-200 font-medium">{t("總筆數")}</p>
              <p className="text-3xl font-extrabold leading-none mt-1">
                {state.loadError ? (
                  <span className="text-lg font-bold text-amber-200">{t("暫無法讀取")}</span>
                ) : (
                  <>
                    {state.totalCount}
                    <span className="text-base font-semibold ml-1">{t("筆")}</span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-emerald-800/80">
            <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              {state.loadError ? (
                <span className="bg-amber-400 text-stone-950 px-3 py-1 rounded-full">
                  {t("暫時無法讀取本機紀錄")}
                </span>
              ) : (
                <>
                  <span className="bg-emerald-900/90 text-emerald-100 px-3 py-1 rounded-full">
                    {t("已上傳 {n} 筆", { n: state.uploadedCount })}
                  </span>
                  <span
                    className={`px-3 py-1 rounded-full ${
                      state.pendingCount > 0
                        ? "bg-amber-400 text-stone-950"
                        : "bg-emerald-900/90 text-emerald-200"
                    }`}
                  >
                    {t("待上傳 {n} 筆", { n: state.pendingCount })}
                  </span>
                  {state.failedCount > 0 && (
                    <span className="bg-red-500 text-white px-3 py-1 rounded-full">
                      {t("異常保留 {n} 筆", { n: state.failedCount })}
                    </span>
                  )}
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <Link
                href="/scorecard"
                className="text-sm font-bold text-emerald-200 underline underline-offset-4 hover:text-white"
              >
                {t("成績")}
              </Link>
              <Link
                href="/stats"
                className="text-sm font-bold text-emerald-200 underline underline-offset-4 hover:text-white"
              >
                {t("距離與分析")}
              </Link>
              <Link
                href="/map"
                className="text-sm font-bold text-emerald-200 underline underline-offset-4 hover:text-white"
              >
                {t("衛星地圖")}
              </Link>
              <Link
                href="/clubs"
                className="text-sm font-bold text-emerald-200 underline underline-offset-4 hover:text-white"
              >
                {t("我的球桿")}
              </Link>
              <Link
                href="/events"
                className="text-sm font-bold text-emerald-200 underline underline-offset-4 hover:text-white"
              >
                {t("查看事件清單 →")}
              </Link>
              <LangToggle />
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-5 space-y-5">
        <ClubPad
          state={state}
          controllerRef={controllerRef}
          undoState={undoState}
          setUndoState={setUndoState}
        />

        <section
          aria-label={t("感應控制")}
          className="bg-white rounded-3xl p-5 shadow-sm border border-stone-200 space-y-4"
        >
          {!isScanning ? (
            <button
              type="button"
              onClick={handleStart}
              disabled={isStarting}
              className="w-full min-h-[72px] rounded-2xl bg-emerald-700 active:bg-emerald-800 disabled:bg-emerald-600/70 text-white text-2xl font-bold tracking-wide shadow-md transition-colors cursor-pointer"
            >
              {t(isStarting ? "正在啟動 NFC…" : "開始刷標籤")}
            </button>
          ) : (
            <div className="space-y-3">
              <div className="rounded-2xl bg-emerald-50 border-2 border-emerald-600 px-4 py-4 flex items-center gap-3">
                <span
                  className="inline-block w-4 h-4 rounded-full bg-emerald-600 animate-pulse shrink-0"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <p className="text-2xl font-bold text-emerald-950">
                    {t("感應中・請碰標籤")}
                  </p>
                  <p className="text-base text-emerald-900 mt-0.5">
                    {t("手機背面輕碰 NFC 標籤就會直接存檔")}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleStop}
                className="w-full min-h-[52px] rounded-xl bg-stone-200 active:bg-stone-300 text-stone-900 text-lg font-semibold transition-colors cursor-pointer"
              >
                {t("停止感應")}
              </button>
            </div>
          )}

          {state.isBusySaving && (
            <p
              className="text-lg font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5"
              role="status"
            >
              {t("正在寫入紀錄，請稍候…")}
            </p>
          )}

          {state.locationNotice && (
            <div
              className={`rounded-xl px-4 py-3 text-base font-medium border ${
                state.locationNotice.kind === "ready"
                  ? "bg-emerald-50/70 border-emerald-200 text-emerald-950"
                  : state.locationNotice.kind === "warning"
                    ? "bg-amber-50 border-amber-300 text-amber-950"
                    : "bg-stone-50 border-stone-200 text-stone-800"
              }`}
            >
              {t(state.locationNotice.text)}
            </div>
          )}
        </section>

        <section
          aria-label={t("登入與上傳狀態")}
          className="bg-white rounded-2xl p-4 shadow-sm border border-stone-200 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <p className="text-base font-bold text-stone-900">
                {t(
                  needsLogin
                    ? "請重新登入"
                    : state.syncStatus === "syncing"
                      ? "自動上傳中…"
                      : state.syncStatus === "offline"
                        ? "離線模式（紀錄已存手機）"
                        : state.authStatus === "authenticated" && account === "anon"
                          ? "免登入使用中・自動上傳"
                          : state.authStatus === "authenticated"
                            ? "已登入・自動補傳啟用"
                            : "雲端補傳",
                )}
              </p>
              {state.syncNotice && (
                <p className="text-sm text-stone-700">{t(state.syncNotice)}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {state.pendingCount > 0 && !needsLogin && (
                <button
                  type="button"
                  onClick={handleManualSync}
                  className="px-3.5 py-2 rounded-xl bg-emerald-100 text-emerald-950 text-sm font-bold cursor-pointer"
                >
                  {t("立即補傳")}
                </button>
              )}
              {state.failedCount > 0 && (
                <button
                  type="button"
                  onClick={() => handleRetryFailed()}
                  className="px-3.5 py-2 rounded-xl bg-red-100 text-red-900 text-sm font-bold cursor-pointer"
                >
                  {t("重試異常紀錄（{n} 筆）", { n: state.failedCount })}
                </button>
              )}
              {state.authStatus === "authenticated" && account !== "anon" ? (
                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={authBusy}
                  className="px-3.5 py-2 rounded-xl bg-stone-200 text-stone-900 text-sm font-semibold cursor-pointer"
                >
                  {t("登出")}
                </button>
              ) : (
                !shouldShowLoginForm && (
                  <button
                    type="button"
                    onClick={() => setShowLoginBox(true)}
                    className="px-3.5 py-2 rounded-xl bg-emerald-700 text-white text-sm font-bold cursor-pointer"
                  >
                    {t(account === "anon" ? "管理者登入" : "登入上傳")}
                  </button>
                )
              )}
            </div>
          </div>

          {shouldShowLoginForm && (
            <form onSubmit={handleLogin} className="space-y-3 pt-2 border-t border-stone-200">
              {needsLogin && (
                <p className="text-sm font-semibold text-amber-900 bg-amber-50 border border-amber-300 rounded-xl px-3 py-2">
                  {t("請重新登入以自動補傳待上傳紀錄（未登入仍可繼續離線刷標籤）。")}
                </p>
              )}
              <div className="flex gap-2">
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t("請輸入網頁登入密碼")}
                  autoComplete="current-password"
                  aria-label={t("網頁登入密碼")}
                  className="flex-1 min-w-0 rounded-xl border border-stone-300 px-3.5 py-2.5 text-base bg-stone-50"
                />
                <button
                  type="submit"
                  disabled={authBusy}
                  className="px-5 py-2.5 rounded-xl bg-emerald-700 text-white text-base font-bold cursor-pointer disabled:opacity-60 shrink-0"
                >
                  {t(authBusy ? "登入中…" : "登入")}
                </button>
              </div>
              {authError && (
                <p className="text-sm font-semibold text-red-700" role="alert">
                  {t(authError)}
                </p>
              )}
            </form>
          )}
        </section>

        {state.banner && (
          <section
            role={state.banner.kind === "error" ? "alert" : "status"}
            aria-live="assertive"
            className={`rounded-2xl p-4 border-2 shadow-sm ${
              state.banner.kind === "success"
                ? "bg-emerald-50 border-emerald-600 text-emerald-950"
                : state.banner.kind === "warning"
                  ? "bg-amber-50 border-amber-500 text-amber-950"
                  : state.banner.kind === "error"
                    ? "bg-red-50 border-red-600 text-red-950"
                    : "bg-sky-50 border-sky-500 text-sky-950"
            }`}
          >
            <p className="text-xl font-bold">{t(state.banner.title)}</p>
            <p className="text-base mt-1 leading-relaxed">
              {t(state.banner.detail)}
            </p>
          </section>
        )}

        <section aria-label={t("刷卡紀錄清單")} className="space-y-3 pb-8">
          <div className="flex items-baseline justify-between px-1">
            <h2 className="text-2xl font-bold text-stone-950">
              {t("刷卡紀錄（最新在最上）")}
            </h2>
            {!state.loadError && (
              <span className="text-lg font-bold text-emerald-900">
                {t("共 {n} 筆", { n: state.totalCount })}
              </span>
            )}
          </div>

          {!state.isLoaded ? (
            <div className="bg-white rounded-2xl p-6 border border-stone-200 text-lg text-stone-700">
              {t("正在讀取手機裡的紀錄…")}
            </div>
          ) : state.loadError ? (
            <div className="bg-amber-50 rounded-2xl p-6 border-2 border-amber-400 text-lg text-amber-950 leading-relaxed font-medium">
              {t("暫時無法讀取手機裡的既有紀錄，請依上方提示處理（例如先關閉其他舊的高爾夫分頁）後重新整理本頁；原本的紀錄不會遺失。")}
            </div>
          ) : state.records.length === 0 ? (
            <div className="bg-white rounded-2xl p-6 border border-stone-200 text-lg text-stone-700 leading-relaxed">
              {t("目前還沒有紀錄。按下上方「開始刷標籤」後，將手機背面靠近 NFC 標籤就會出現在這裡。")}
            </div>
          ) : (
            <ol className="space-y-3">
              {state.records.map((record, index) => {
                const isLatest = index === 0;
                const hasLocation =
                  record.lat !== null &&
                  record.lon !== null &&
                  record.accuracy_m !== null;
                const uploadState = state.uploadStates[record.seq];
                const uploadStatus = uploadState?.status ?? "pending";

                return (
                  <li
                    key={record.seq}
                    className={`bg-white rounded-2xl p-4 shadow-sm border-2 space-y-2.5 ${
                      isLatest ? "border-emerald-600" : "border-stone-200"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-lg font-extrabold text-emerald-900">
                          #{record.seq}
                        </span>
                        {isUndone(undoState, record) && (
                          <span className="text-sm font-bold bg-stone-300 text-stone-900 px-2.5 py-0.5 rounded-full">
                            {t("已撤銷")}
                          </span>
                        )}
                        {isLatest && (
                          <span className="text-sm font-bold bg-emerald-700 text-white px-2.5 py-0.5 rounded-full">
                            {t("最新")}
                          </span>
                        )}
                        <span
                          className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                            uploadStatus === "uploaded"
                              ? "bg-emerald-100 text-emerald-900"
                              : uploadStatus === "failed"
                                ? "bg-red-100 text-red-900"
                                : "bg-amber-100 text-amber-950"
                          }`}
                        >
                          {uploadStatus === "uploaded"
                            ? t("已上傳")
                            : uploadStatus === "failed"
                              ? t("上傳異常（{code}，已保留）", { code: uploadState?.error_code ?? "" })
                              : t("待上傳")}
                        </span>
                      </div>
                      <time
                        dateTime={record.utc_time}
                        className="text-base font-semibold text-stone-700"
                      >
                        {formatLocalDateTime(record.utc_time)}
                      </time>
                    </div>

                    {(() => {
                      const tagInfo = resolveTagDisplay(record.tag_uid, state.tagBindings);
                      return (
                        <div
                          className={`rounded-xl px-3.5 py-2.5 border ${
                            tagInfo.isPenalty
                              ? "bg-rose-50 border-rose-200"
                              : "bg-stone-50 border-stone-200"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              {tagInfo.isBound ? (
                                <>
                                  <span
                                    aria-hidden="true"
                                    className={`inline-flex items-center justify-center w-8 h-8 rounded-full text-base font-bold shrink-0 ${
                                      tagInfo.isPenalty
                                        ? "bg-rose-600 text-white"
                                        : "bg-emerald-700 text-white"
                                    }`}
                                  >
                                    {tagInfo.isPenalty ? "⚑" : "⛳"}
                                  </span>
                                  <p
                                    className={`text-2xl font-extrabold tracking-tight break-all ${
                                      tagInfo.isPenalty ? "text-rose-950" : "text-stone-950"
                                    }`}
                                  >
                                    {t(tagInfo.displayName ?? "")}
                                  </p>
                                  {tagInfo.isPenalty && (
                                    <span className="text-xs font-bold bg-rose-200 text-rose-950 px-2 py-0.5 rounded-full">
                                      {t("罰桿標記")}
                                    </span>
                                  )}
                                  {tagInfo.isDisabled && (
                                    <span className="text-xs font-bold bg-amber-200 text-amber-950 px-2 py-0.5 rounded-full">
                                      {t("已停用")}
                                    </span>
                                  )}
                                </>
                              ) : (
                                <>
                                  <p className="text-xl font-bold text-stone-700">{t("未綁定")}</p>
                                  <Link
                                    href={`/clubs?tag=${encodeURIComponent(record.tag_uid)}`}
                                    className="px-3 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold"
                                  >
                                    {t("前往綁定")}
                                  </Link>
                                </>
                              )}
                            </div>
                          </div>
                          <p className="font-mono text-xs text-stone-500 tracking-wider break-all mt-1">
                            {buttonBinding(record.tag_uid)
                              ? t("按鍵記桿")
                              : t("貼紙號碼：{uid}", { uid: record.tag_uid })}
                          </p>
                        </div>
                      );
                    })()}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div>
                        <p className="text-xs font-semibold text-stone-600">
                          {t("位置")}
                        </p>
                        {hasLocation ? (
                          <p className="font-mono text-lg font-semibold text-stone-900 mt-0.5">
                            {record.lat!.toFixed(5)}, {record.lon!.toFixed(5)}
                          </p>
                        ) : (
                          <p className="text-xl font-bold text-amber-800 mt-0.5">
                            {t("無定位")}
                          </p>
                        )}
                      </div>

                      {hasLocation ? (
                        <span className="text-base font-bold bg-emerald-100 text-emerald-950 px-3 py-1 rounded-xl">
                          {t("誤差 ±{n} 公尺", { n: formatAccuracyMeters(record.accuracy_m!) })}
                        </span>
                      ) : (
                        <span className="text-sm font-semibold bg-amber-100 text-amber-950 px-3 py-1 rounded-xl">
                          {t(describeLocationStatus(record.location_status))}
                        </span>
                      )}
                    </div>

                    {uploadStatus === "failed" && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium text-red-800 bg-red-50 rounded-xl px-3 py-2 border border-red-200">
                        <span>{t(uploadState?.error_message || "此筆上傳異常，已保留於本機")}</span>
                        <button
                          type="button"
                          onClick={() => handleRetryFailed([record.seq])}
                          className="px-3 py-1 rounded-lg bg-red-700 text-white text-xs font-bold cursor-pointer shrink-0"
                        >
                          {t("重試此筆")}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        {account === "anon" && <DeleteMyData />}
      </div>
    </main>
  );
}
