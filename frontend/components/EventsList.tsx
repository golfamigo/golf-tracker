"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { formatAccuracyMeters } from "../lib/location.mjs";
import { fetchWithTimeout, LOGIN_TIMEOUT_MS } from "../lib/uploader.mjs";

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
  lat: number | null;
  lon: number | null;
  accuracy_m: number | null;
  hdop: number | null;
  sats: number | null;
  battery_mv: number | null;
}

interface EventsPageResponse {
  items: ServerEventItem[];
  total: number;
  next_before_id: number | null;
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
  const [authState, setAuthState] = useState<"loading" | "authenticated" | "unauthenticated">(
    "loading",
  );
  const [items, setItems] = useState<ServerEventItem[]>([]);
  const [total, setTotal] = useState(0);
  const [nextBeforeId, setNextBeforeId] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const loadPage = useCallback(async (beforeId: number | null, append: boolean) => {
    setErrorMessage(null);
    if (append) {
      setLoadingMore(true);
    }
    try {
      const qs = new URLSearchParams({ limit: "50" });
      if (beforeId !== null) {
        qs.set("before_id", String(beforeId));
      }
      const response = await fetch(`/api/v1/events?${qs.toString()}`, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });
      if (response.status === 401) {
        setItems([]);
        setTotal(0);
        setNextBeforeId(null);
        setAuthState("unauthenticated");
        return;
      }
      if (!response.ok) {
        setErrorMessage("載入事件清單失敗，請稍後再試。");
        setAuthState("authenticated");
        return;
      }
      const data = (await response.json()) as EventsPageResponse;
      setAuthState("authenticated");
      setTotal(data.total);
      setNextBeforeId(data.next_before_id);
      if (append) {
        setItems((prev) => {
          const seen = new Set(prev.map((row) => row.id));
          const merged = [...prev];
          for (const row of data.items) {
            if (!seen.has(row.id)) {
              merged.push(row);
            }
          }
          return merged;
        });
      } else {
        setItems(data.items);
      }
    } catch {
      setErrorMessage("無法連線至伺服器，請檢查網路狀態。");
    } finally {
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    void loadPage(null, false);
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
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Ignore network errors on logout.
    }
    setItems([]);
    setTotal(0);
    setNextBeforeId(null);
    setAuthState("unauthenticated");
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
              已上傳事件清單
            </h1>
          </div>
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="px-4 py-2 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-sm font-bold"
            >
              ← 回到刷標籤頁
            </Link>
            {authState === "authenticated" && (
              <button
                type="button"
                onClick={handleLogout}
                className="px-4 py-2 rounded-xl bg-emerald-900 border border-emerald-700 text-emerald-100 text-sm font-semibold cursor-pointer"
              >
                登出
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="max-w-3xl mx-auto px-4 py-6 space-y-5">
        {authState === "loading" && (
          <div className="bg-white rounded-2xl p-6 border border-stone-200 text-lg text-stone-700">
            正在確認登入狀態…
          </div>
        )}

        {authState === "unauthenticated" && (
          <section className="bg-white rounded-3xl p-6 shadow-sm border border-stone-200 max-w-md mx-auto space-y-4">
            <h2 className="text-2xl font-bold text-stone-950">請先登入</h2>
            <p className="text-base text-stone-700">
              事件清單受密碼保護，未登入無法檢視任何紀錄。
            </p>
            <form onSubmit={handleLogin} className="space-y-3">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="請輸入網頁登入密碼"
                autoComplete="current-password"
                aria-label="網頁登入密碼"
                className="w-full rounded-xl border border-stone-300 px-4 py-3 text-lg bg-stone-50"
              />
              <button
                type="submit"
                disabled={loginBusy}
                className="w-full min-h-[52px] rounded-xl bg-emerald-700 text-white text-lg font-bold cursor-pointer disabled:opacity-60"
              >
                {loginBusy ? "登入中…" : "登入檢視清單"}
              </button>
              {loginError && (
                <p className="text-sm font-semibold text-red-700" role="alert">
                  {loginError}
                </p>
              )}
            </form>
          </section>
        )}

        {authState === "authenticated" && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xl font-bold text-stone-900">
                伺服器總筆數：{total} 筆（依最新收到順序排列）
              </p>
              <button
                type="button"
                onClick={() => void loadPage(null, false)}
                className="px-4 py-2 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
              >
                重新整理
              </button>
            </div>

            {errorMessage && (
              <div
                role="alert"
                className="rounded-2xl bg-red-50 border border-red-300 p-4 text-red-900 font-semibold"
              >
                {errorMessage}
              </div>
            )}

            {items.length === 0 ? (
              <div className="bg-white rounded-2xl p-6 border border-stone-200 text-lg text-stone-700">
                目前伺服器還沒有任何事件紀錄。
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
                            {item.source === "phone" ? "手機" : "硬體"}
                          </span>
                          <span className="font-mono text-xs bg-stone-100 text-stone-700 px-2 py-0.5 rounded">
                            boot {item.boot_id} / seq {item.seq}
                          </span>
                        </div>
                        <time className="text-sm font-semibold text-stone-700">
                          {formatLocalDateTime(item.utc_time)}
                        </time>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div className="bg-stone-50 rounded-xl px-3 py-2 border border-stone-200">
                          <p className="text-xs font-semibold text-stone-600">標籤 UID</p>
                          <p className="font-mono text-xl font-bold text-stone-950 break-all">
                            {item.tag_uid}
                          </p>
                        </div>
                        <div className="bg-stone-50 rounded-xl px-3 py-2 border border-stone-200">
                          <p className="text-xs font-semibold text-stone-600">位置與誤差</p>
                          {hasLocation ? (
                            <p className="font-mono text-base font-semibold text-stone-900">
                              {item.lat!.toFixed(5)}, {item.lon!.toFixed(5)}
                              {item.accuracy_m !== null && (
                                <span className="ml-2 text-emerald-900 font-sans text-sm font-bold">
                                  (±{formatAccuracyMeters(item.accuracy_m)} 公尺)
                                </span>
                              )}
                              {item.accuracy_m === null && item.hdop !== null && (
                                <span className="ml-2 text-emerald-900 font-sans text-sm font-bold">
                                  (HDOP {item.hdop})
                                </span>
                              )}
                            </p>
                          ) : (
                            <p className="text-base font-bold text-amber-800">無定位</p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600 pt-0.5">
                        <span className="font-mono break-all">來源：{item.device_id}</span>
                        <span>收到時間：{formatLocalDateTime(item.received_at)}</span>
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
                  {loadingMore ? "載入中…" : "載入更早紀錄"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
