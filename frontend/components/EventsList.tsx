"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatAccuracyMeters } from "../lib/location.mjs";
import {
  EVENTS_TIMEOUT_MS,
  fetchEventsPage,
  fetchWithTimeout,
  LOGIN_TIMEOUT_MS,
  reduceEventsLoadState,
  type EventsLoadState,
} from "../lib/uploader.mjs";
import LangToggle from "./LangToggle";
import { useLang } from "./useLang";

interface ServerEventItem {
  id: number;
  device_id: string;
  source: "phone" | "hardware";
  boot_id: number;
  seq: number;
  received_at: string;
  utc_time: string | null;
  uptime_ms: number | null;
  tag_uid: string;
  tag_name: string | null;
  tag_kind: "club" | "penalty" | null;
  club_category: "wood" | "hybrid" | "iron" | "wedge" | "putter" | null;
  tag_disabled: boolean | null;
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  hdop: number | null;
  sats: number | null;
  battery_mv: number | null;
}

function formatLocalDateTime(utcIso: string | null): string {
  if (!utcIso) {
    return "無衛星時間";
  }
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

export default function EventsList() {
  const { t } = useLang();
  const [listState, setListState] = useState<EventsLoadState<ServerEventItem>>({
    authState: "loading",
    items: [],
    total: 0,
    nextBeforeId: null,
    errorMessage: null,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [password, setPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const activeControllerRef = useRef<AbortController | null>(null);
  const reqSeqRef = useRef(0);

  const { authState, items, total, nextBeforeId, errorMessage } = listState;

  const loadPage = useCallback(async (beforeId: number | null, append: boolean) => {
    const reqId = reqSeqRef.current + 1;
    reqSeqRef.current = reqId;
    if (activeControllerRef.current) {
      try {
        activeControllerRef.current.abort();
      } catch {
        // Ignore abort errors on superseded request.
      }
    }
    const controller = new AbortController();
    activeControllerRef.current = controller;

    setListState((prev) => ({
      ...prev,
      authState: prev.authState === "authenticated" ? "authenticated" : "loading",
      errorMessage: null,
    }));
    if (append) {
      setLoadingMore(true);
    }

    try {
      const result = await fetchEventsPage<ServerEventItem>({
        fetchImpl: fetch,
        beforeId,
        limit: 50,
        timeoutMs: EVENTS_TIMEOUT_MS,
        controller,
      });
      if (reqSeqRef.current !== reqId) {
        return;
      }
      setListState((prev) => reduceEventsLoadState(prev, result, { append }));
    } finally {
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
      }
      if (reqSeqRef.current === reqId) {
        setLoadingMore(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadPage(null, false);
    return () => {
      reqSeqRef.current += 1;
      if (activeControllerRef.current) {
        try {
          activeControllerRef.current.abort();
        } catch {
          // Ignore unmount abort errors.
        }
        activeControllerRef.current = null;
      }
    };
  }, [loadPage]);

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
        await loadPage(null, false);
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
    reqSeqRef.current += 1;
    if (activeControllerRef.current) {
      try {
        activeControllerRef.current.abort();
      } catch {
        // Ignore abort errors on logout.
      }
      activeControllerRef.current = null;
    }
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Ignore network errors on logout.
    }
    setListState({
      authState: "unauthenticated",
      items: [],
      total: 0,
      nextBeforeId: null,
      errorMessage: null,
    });
  };

  return (
    <main className="min-h-screen bg-stone-100 text-stone-950">
      <header className="bg-emerald-950 text-white px-5 pt-6 pb-5 shadow-md">
        <div className="max-w-3xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold tracking-wider text-emerald-300">
              Golf Tracker
            </p>
            <h1 className="text-3xl font-bold tracking-tight mt-0.5">
              {t("已上傳事件清單")}
            </h1>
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
              href="/clubs"
              className="px-4 py-2 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-sm font-bold"
            >
              {t("我的球桿")}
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
            {t("正在確認登入狀態…")}
          </div>
        )}

        {authState === "error" && (
          <section
            role="alert"
            className="bg-white rounded-3xl p-6 shadow-sm border border-red-200 max-w-md mx-auto space-y-4"
          >
            <h2 className="text-2xl font-bold text-red-900">{t("無法連線至伺服器")}</h2>
            <p className="text-base text-stone-700">
              {t(errorMessage ?? "無法連線至伺服器，請檢查網路狀態後重試。")}
            </p>
            <button
              type="button"
              onClick={() => void loadPage(null, false)}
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
              {t("事件清單受密碼保護，未登入無法檢視任何紀錄。")}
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
                {loginBusy ? t("登入中…") : t("登入檢視清單")}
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
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xl font-bold text-stone-900">
                {t("伺服器總筆數：{n} 筆（依最新收到順序排列）", { n: total })}
              </p>
              <button
                type="button"
                onClick={() => void loadPage(null, false)}
                className="px-4 py-2 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
              >
                {t("重新整理")}
              </button>
            </div>

            {errorMessage && (
              <div
                role="alert"
                className="rounded-2xl bg-red-50 border border-red-300 p-4 text-red-900 font-semibold flex flex-wrap items-center justify-between gap-3"
              >
                <span>{t(errorMessage)}</span>
                <button
                  type="button"
                  onClick={() => void loadPage(null, false)}
                  className="px-4 py-1.5 rounded-xl bg-red-700 hover:bg-red-800 text-white text-sm font-bold cursor-pointer"
                >
                  {t("重試")}
                </button>
              </div>
            )}

            {items.length === 0 ? (
              <div className="bg-white rounded-2xl p-6 border border-stone-200 text-lg text-stone-700">
                {t("目前伺服器還沒有任何事件紀錄。")}
              </div>
            ) : (
              <ol className="space-y-3">
                {items.map((item) => {
                  const hasLocation = item.lat !== null && item.lon !== null;
                  return (
                    <li
                      key={item.id}
                      className="bg-white rounded-2xl p-4 shadow-sm border border-stone-200 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-extrabold text-emerald-900">
                            ID #{item.id}
                          </span>
                          <span
                            className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
                              item.source === "phone"
                                ? "bg-sky-100 text-sky-900"
                                : "bg-emerald-100 text-emerald-900"
                            }`}
                          >
                            {item.source === "phone" ? t("手機") : t("硬體")}
                          </span>
                          <span className="font-mono text-xs bg-stone-100 text-stone-700 px-2 py-0.5 rounded">
                            boot {item.boot_id} / seq {item.seq}
                          </span>
                        </div>
                        <time className="text-sm font-semibold text-stone-700">
                          {t(formatLocalDateTime(item.utc_time))}
                        </time>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div
                          className={`rounded-xl px-3 py-2 border ${
                            item.tag_kind === "penalty"
                              ? "bg-rose-50 border-rose-200"
                              : "bg-stone-50 border-stone-200"
                          }`}
                        >
                          <p className="text-xs font-semibold text-stone-600">{t("球桿／貼紙")}</p>
                          <div className="flex flex-wrap items-center gap-2 mt-0.5">
                            {item.tag_name ? (
                              <>
                                <span
                                  aria-hidden="true"
                                  className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold shrink-0 ${
                                    item.tag_kind === "penalty"
                                      ? "bg-rose-600 text-white"
                                      : "bg-emerald-700 text-white"
                                  }`}
                                >
                                  {item.tag_kind === "penalty" ? "⚑" : "⛳"}
                                </span>
                                <p
                                  className={`text-xl font-extrabold break-all ${
                                    item.tag_kind === "penalty" ? "text-rose-950" : "text-stone-950"
                                  }`}
                                >
                                  {t(item.tag_name)}
                                </p>
                                {item.tag_disabled && (
                                  <span className="text-xs font-bold bg-amber-300 text-amber-950 px-2 py-0.5 rounded-full">
                                    {t("已停用")}
                                  </span>
                                )}
                              </>
                            ) : (
                              <>
                                <p className="text-lg font-bold text-stone-700">{t("未綁定")}</p>
                                <Link
                                  href={`/clubs?tag=${encodeURIComponent(item.tag_uid)}`}
                                  className="px-2.5 py-0.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold"
                                >
                                  {t("前往綁定")}
                                </Link>
                              </>
                            )}
                          </div>
                          <p className="font-mono text-xs text-stone-500 break-all mt-1">
                            {item.tag_uid}
                          </p>
                        </div>
                        <div className="bg-stone-50 rounded-xl px-3 py-2 border border-stone-200">
                          <p className="text-xs font-semibold text-stone-600">{t("位置與誤差")}</p>
                          {hasLocation ? (
                            <p className="font-mono text-base font-semibold text-stone-900">
                              {item.lat!.toFixed(5)}, {item.lon!.toFixed(5)}
                              {item.accuracy_m !== null && (
                                <span className="ml-2 text-emerald-900 font-sans text-sm font-bold">
                                  ({t("±{n} 公尺", { n: formatAccuracyMeters(item.accuracy_m) })})
                                </span>
                              )}
                              {item.accuracy_m === null && item.hdop !== null && (
                                <span className="ml-2 text-emerald-900 font-sans text-sm font-bold">
                                  (HDOP {item.hdop})
                                </span>
                              )}
                            </p>
                          ) : (
                            <p className="text-base font-bold text-amber-800">{t("無定位")}</p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600 pt-0.5">
                        <span className="font-mono break-all">{t("來源：{id}", { id: item.device_id })}</span>
                        <span>{t("收到時間：{time}", { time: t(formatLocalDateTime(item.received_at)) })}</span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            {nextBeforeId !== null && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => void loadPage(nextBeforeId, true)}
                  disabled={loadingMore}
                  className="w-full min-h-[52px] rounded-2xl bg-white border-2 border-emerald-700 text-emerald-900 text-lg font-bold cursor-pointer disabled:opacity-60"
                >
                  {loadingMore ? t("載入中…") : t("載入更早紀錄")}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
