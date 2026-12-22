"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import HoleMapPanel from "./HoleMapPanel";
import { MAP_ADJUST_TIMEOUT_MS, postEventAdjustment } from "../lib/map-client.mjs";
import { formatTaipeiTime } from "../lib/map-geometry.mjs";
import {
  fetchRoundScorecard,
  fetchRoundsList,
  postEventHoleOverride,
  postRoundHoleStrokes,
  postSuggestionResolve,
  SCORECARD_FETCH_TIMEOUT_MS,
  SCORECARD_WRITE_TIMEOUT_MS,
  type HoleOverridePayload,
  type HoleStrokesPayload,
  type RoundScorecard,
  type RoundsListResponse,
  type ScorecardEventItem,
  type ScorecardHole,
  type ScorecardSuggestion,
  type SuggestionResolvePayload,
} from "../lib/scorecard-client.mjs";
import {
  createDemoScorecardStore,
  DEMO_SCORECARD_BADGE,
  type DemoScorecardStore,
} from "../lib/scorecard-demo-data.mjs";
import {
  computeNextStrokeAdjustmentPayload,
  describeProvisionalReason,
  describeSuggestionPrompt,
  formatScoreCell,
  formatTaipeiDateRange,
  formatToPar,
  getShotDisplayName,
  getUnaccountedEvents,
  hasRepeatedHolesWarning,
  OSM_ATTRIBUTION,
} from "../lib/scorecard-logic.mjs";
import { fetchWithTimeout, LOGIN_TIMEOUT_MS } from "../lib/uploader.mjs";

type PageAuthState = "loading" | "authenticated" | "unauthenticated" | "error";
type ActiveView = "list" | "scorecard" | "hole" | "unaccounted";

interface ActionBanner {
  kind: "success" | "offline" | "server" | "error";
  text: string;
}

const ALL_HOLE_OPTIONS = Array.from({ length: 18 }, (_, i) => i + 1);

export default function ScorecardWorkspace() {
  const searchParams = useSearchParams();
  const isDemoMode = searchParams.get("demo") === "1";

  const [authState, setAuthState] = useState<PageAuthState>(
    isDemoMode ? "authenticated" : "loading",
  );
  const [pageError, setPageError] = useState<{ kind: string; message: string } | null>(null);
  const [password, setPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [reauthNotice, setReauthNotice] = useState<string | null>(null);

  const [roundsData, setRoundsData] = useState<RoundsListResponse | null>(null);
  const [activeView, setActiveView] = useState<ActiveView>("list");
  const [selectedRoundId, setSelectedRoundId] = useState<string | null>(null);
  const [scorecard, setScorecard] = useState<RoundScorecard | null>(null);
  const [selectedHoleNumber, setSelectedHoleNumber] = useState<number | null>(null);
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
  const [showResolvedSuggestions, setShowResolvedSuggestions] = useState(false);
  const [showHiddenEvents, setShowHiddenEvents] = useState(false);

  const [loadingScorecard, setLoadingScorecard] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionBanner, setActionBanner] = useState<ActionBanner | null>(null);
  const [isOffline, setIsOffline] = useState(false);

  const demoStoreRef = useRef<DemoScorecardStore | null>(null);
  const listFetchRef = useRef<AbortController | null>(null);
  const detailFetchRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const selectedRoundIdRef = useRef<string | null>(null);
  selectedRoundIdRef.current = selectedRoundId;

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    setIsOffline(!navigator.onLine);
    const onOffline = () => setIsOffline(true);
    const onOnline = () => setIsOffline(false);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  const loadRoundsList = useCallback(async () => {
    if (isDemoMode) {
      if (!demoStoreRef.current) {
        demoStoreRef.current = createDemoScorecardStore();
      }
      setRoundsData(demoStoreRef.current.getRoundsList());
      setAuthState("authenticated");
      setPageError(null);
      return;
    }

    const seq = ++listSeqRef.current;
    listFetchRef.current?.abort();
    const controller = new AbortController();
    listFetchRef.current = controller;

    setPageError(null);
    const res = await fetchRoundsList({
      fetchImpl: fetch,
      timeoutMs: SCORECARD_FETCH_TIMEOUT_MS,
      controller,
    });
    if (listSeqRef.current !== seq || res.kind === "aborted") {
      return;
    }
    if (res.kind === "unauthenticated") {
      setAuthState("unauthenticated");
      setRoundsData(null);
      setScorecard(null);
      return;
    }
    if (res.kind !== "ok") {
      setPageError({ kind: res.kind, message: res.message });
      setAuthState("error");
      return;
    }
    setRoundsData(res.data);
    setAuthState("authenticated");
  }, [isDemoMode]);

  const loadRoundScorecard = useCallback(
    async (roundId: string, options?: { keepView?: boolean }) => {
      if (!roundId) {
        return false;
      }
      if (isDemoMode) {
        if (!demoStoreRef.current) {
          demoStoreRef.current = createDemoScorecardStore();
        }
        const sc = demoStoreRef.current.getScorecard(roundId);
        if (!sc) {
          setActionBanner({ kind: "error", text: "找不到該場示範球局。" });
          return false;
        }
        setSelectedRoundId(sc.round_id);
        setScorecard(sc);
        setRoundsData(demoStoreRef.current.getRoundsList());
        if (!options?.keepView) {
          setActiveView("scorecard");
          setSelectedHoleNumber(null);
        }
        return true;
      }

      const seq = ++detailSeqRef.current;
      detailFetchRef.current?.abort();
      const controller = new AbortController();
      detailFetchRef.current = controller;

      setLoadingScorecard(true);
      setActionBanner(null);
      try {
        const res = await fetchRoundScorecard({
          roundId,
          fetchImpl: fetch,
          timeoutMs: SCORECARD_FETCH_TIMEOUT_MS,
          controller,
        });
        if (detailSeqRef.current !== seq || res.kind === "aborted") {
          return false;
        }
        if (res.kind === "unauthenticated") {
          setAuthState("unauthenticated");
          setReauthNotice("登入已過期，請重新登入後再檢視最新成績。");
          setScorecard(null);
          return false;
        }
        if (res.kind !== "ok") {
          // 絕不把舊成績偽裝成新成績：若切換別場失敗，清除舊成績並顯示明確錯誤
          if (selectedRoundIdRef.current !== roundId) {
            setScorecard(null);
          }
          setActionBanner({
            kind: res.kind === "offline" ? "offline" : res.kind === "server" ? "server" : "error",
            text: res.message,
          });
          return false;
        }
        setSelectedRoundId(res.scorecard.round_id);
        setScorecard(res.scorecard);
        if (!options?.keepView) {
          setActiveView("scorecard");
          setSelectedHoleNumber(null);
        }
        return true;
      } finally {
        if (detailSeqRef.current === seq) {
          setLoadingScorecard(false);
        }
      }
    },
    [isDemoMode],
  );

  // 初始化載入（含 URL 參數支援 ?demo=1&round=...&hole=...）
  useEffect(() => {
    const initialRound = searchParams.get("round");
    const initialHoleRaw = searchParams.get("hole");
    const initialView = searchParams.get("view");

    void (async () => {
      await loadRoundsList();
      if (initialRound) {
        const ok = await loadRoundScorecard(initialRound, { keepView: false });
        if (ok && initialView === "unaccounted") {
          setActiveView("unaccounted");
        } else if (ok && initialHoleRaw) {
          const parsed = Number.parseInt(initialHoleRaw, 10);
          if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 18) {
            setSelectedHoleNumber(parsed);
            setActiveView("hole");
          }
        }
      }
    })();

    return () => {
      listFetchRef.current?.abort();
      detailFetchRef.current?.abort();
    };
  }, [loadRoundScorecard, loadRoundsList, searchParams]);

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
        setReauthNotice(null);
        await loadRoundsList();
        if (selectedRoundIdRef.current) {
          await loadRoundScorecard(selectedRoundIdRef.current, { keepView: true });
        }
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
      setLoginError("登入服務暫時無法使用，請稍後再試。");
    } catch {
      setLoginError(
        !navigator.onLine
          ? "目前沒有網路連線，請恢復網路後再登入。"
          : "無法連線至伺服器，請稍後再試。",
      );
    } finally {
      setLoginBusy(false);
    }
  };

  const handleLogout = async () => {
    listFetchRef.current?.abort();
    detailFetchRef.current?.abort();
    try {
      await fetch("/api/v1/auth/logout", { method: "POST", credentials: "include" });
    } catch {
      // Ignore logout error.
    }
    setRoundsData(null);
    setScorecard(null);
    setSelectedRoundId(null);
    setActiveView("list");
    setAuthState("unauthenticated");
  };

  // 共用寫入後刷新（絕不在寫入失敗時顯示已儲存，也不將舊成績當作已更新）
  const runWriteAndRefresh = async (
    writeFn: () => Promise<
      { kind: "ok"; demoScorecard?: RoundScorecard } | { kind: string; message: string }
    >,
    successMessage: string,
  ) => {
    if (!scorecard || actionBusy) {
      return;
    }
    setActionBusy(true);
    setActionBanner(null);
    try {
      const res = await writeFn();
      if (res.kind === "unauthenticated") {
        setAuthState("unauthenticated");
        setReauthNotice("登入已過期，剛才的變更尚未儲存，請重新登入後再試。");
        setScorecard(null);
        return;
      }
      if (res.kind !== "ok") {
        setActionBanner({
          kind: res.kind === "offline" ? "offline" : res.kind === "server" ? "server" : "error",
          text: "message" in res ? res.message : "儲存失敗，請稍後再試。",
        });
        return;
      }

      if (isDemoMode && "demoScorecard" in res && res.demoScorecard) {
        setScorecard(res.demoScorecard);
        if (demoStoreRef.current) {
          setRoundsData(demoStoreRef.current.getRoundsList());
        }
        setActionBanner({ kind: "success", text: `${successMessage}（示範模式僅存於記憶體）` });
        return;
      }

      const refreshed = await loadRoundScorecard(scorecard.round_id, { keepView: true });
      if (refreshed) {
        void loadRoundsList();
        setActionBanner({ kind: "success", text: successMessage });
      } else {
        setActionBanner({
          kind: "server",
          text: "變更已送出，但讀取最新成績卡失敗，請按「重新整理」確認最新數字。",
        });
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleResolveSuggestion = (
    suggestion: ScorecardSuggestion,
    action: SuggestionResolvePayload["action"],
  ) => {
    if (!scorecard) return;
    const payload: SuggestionResolvePayload = {
      suggestion_type: suggestion.suggestion_type,
      target_event_id: suggestion.target_event_id,
      paired_event_id: suggestion.paired_event_id,
      action,
    };
    const label =
      action === "accept"
        ? "已隱藏該筆紀錄並重算成績"
        : action === "reject"
          ? "已保留兩筆紀錄，不再提示"
          : "已還原該筆建議";
    void runWriteAndRefresh(async () => {
      if (isDemoMode && demoStoreRef.current) {
        const demoRes = demoStoreRef.current.applySuggestionResolve(scorecard.round_id, payload);
        return demoRes.ok
          ? { kind: "ok", demoScorecard: demoRes.scorecard }
          : { kind: "error", message: demoRes.message };
      }
      const res = await postSuggestionResolve({
        payload,
        fetchImpl: fetch,
        timeoutMs: SCORECARD_WRITE_TIMEOUT_MS,
      });
      return res.kind === "ok" ? { kind: "ok" } : res;
    }, label);
  };

  const handleHoleOverride = (eventId: number, payload: HoleOverridePayload) => {
    if (!scorecard) return;
    const label =
      payload.action === "reset"
        ? "已還原為自動分洞"
        : payload.hole_number === 0
          ? "已設為不計入成績"
          : `已改為第 ${payload.hole_number} 洞`;
    void runWriteAndRefresh(async () => {
      if (isDemoMode && demoStoreRef.current) {
        const demoRes = demoStoreRef.current.applyHoleOverride(scorecard.round_id, eventId, payload);
        return demoRes.ok
          ? { kind: "ok", demoScorecard: demoRes.scorecard }
          : { kind: "error", message: demoRes.message };
      }
      const res = await postEventHoleOverride({
        eventId,
        payload,
        fetchImpl: fetch,
        timeoutMs: SCORECARD_WRITE_TIMEOUT_MS,
      });
      return res.kind === "ok" ? { kind: "ok" } : res;
    }, label);
  };

  const handleHoleStrokeDeltaStep = (hole: ScorecardHole, deltaStep: number) => {
    if (!scorecard) return;
    const calc = computeNextStrokeAdjustmentPayload(hole, deltaStep);
    if (!calc.ok) {
      setActionBanner({ kind: "error", text: calc.reason });
      return;
    }
    const label =
      calc.payload.action === "reset"
        ? `第 ${hole.hole_number} 洞桿數已還原`
        : `第 ${hole.hole_number} 洞手動調整為 ${calc.nextDelta > 0 ? `+${calc.nextDelta}` : calc.nextDelta} 桿`;
    void runWriteAndRefresh(async () => {
      if (isDemoMode && demoStoreRef.current) {
        const demoRes = demoStoreRef.current.applyHoleStrokes(
          scorecard.round_id,
          hole.hole_number,
          calc.payload,
        );
        return demoRes.ok
          ? { kind: "ok", demoScorecard: demoRes.scorecard }
          : { kind: "error", message: demoRes.message };
      }
      const res = await postRoundHoleStrokes({
        roundId: scorecard.round_id,
        holeNumber: hole.hole_number,
        payload: calc.payload,
        fetchImpl: fetch,
        timeoutMs: SCORECARD_WRITE_TIMEOUT_MS,
      });
      return res.kind === "ok" ? { kind: "ok" } : res;
    }, label);
  };

  const handleHoleStrokeReset = (hole: ScorecardHole) => {
    if (!scorecard) return;
    const payload: HoleStrokesPayload = { action: "reset" };
    void runWriteAndRefresh(async () => {
      if (isDemoMode && demoStoreRef.current) {
        const demoRes = demoStoreRef.current.applyHoleStrokes(
          scorecard.round_id,
          hole.hole_number,
          payload,
        );
        return demoRes.ok
          ? { kind: "ok", demoScorecard: demoRes.scorecard }
          : { kind: "error", message: demoRes.message };
      }
      const res = await postRoundHoleStrokes({
        roundId: scorecard.round_id,
        holeNumber: hole.hole_number,
        payload,
        fetchImpl: fetch,
        timeoutMs: SCORECARD_WRITE_TIMEOUT_MS,
      });
      return res.kind === "ok" ? { kind: "ok" } : res;
    }, `第 ${hole.hole_number} 洞手動調整已還原`);
  };

  const handleToggleEventVisibility = (ev: ScorecardEventItem, action: "hide" | "show") => {
    if (!scorecard) return;
    const label = action === "hide" ? "已隱藏這筆感應" : "已還原顯示這筆感應";
    void runWriteAndRefresh(async () => {
      if (isDemoMode && demoStoreRef.current) {
        const demoRes = demoStoreRef.current.applyEventVisibility(scorecard.round_id, ev.id, action);
        return demoRes.ok
          ? { kind: "ok", demoScorecard: demoRes.scorecard }
          : { kind: "error", message: demoRes.message };
      }
      const res = await postEventAdjustment({
        eventId: ev.id,
        payload: { action },
        fetchImpl: fetch,
        timeoutMs: MAP_ADJUST_TIMEOUT_MS,
      });
      return res.kind === "ok" ? { kind: "ok" } : { kind: res.kind, message: res.message };
    }, label);
  };

  const eventsById = useMemo(() => {
    const map = new Map<number, ScorecardEventItem>();
    for (const ev of scorecard?.events ?? []) {
      map.set(ev.id, ev);
    }
    return map;
  }, [scorecard]);

  const unaccounted = useMemo(() => getUnaccountedEvents(scorecard), [scorecard]);
  const hiddenEvents = useMemo(
    () => (scorecard?.events ?? []).filter((e) => e.is_hidden),
    [scorecard],
  );
  const front9Holes = useMemo(
    () => (scorecard?.holes ?? []).filter((h) => h.hole_number <= 9),
    [scorecard],
  );
  const back9Holes = useMemo(
    () => (scorecard?.holes ?? []).filter((h) => h.hole_number >= 10),
    [scorecard],
  );
  const activeHole = useMemo(() => {
    if (!scorecard || selectedHoleNumber === null) return null;
    return scorecard.holes.find((h) => h.hole_number === selectedHoleNumber) ?? null;
  }, [scorecard, selectedHoleNumber]);

  const activeHoleEvents = useMemo(() => {
    if (!scorecard || selectedHoleNumber === null) return [];
    return scorecard.events.filter(
      (ev) => !ev.is_hidden && ev.effective_hole === selectedHoleNumber,
    );
  }, [scorecard, selectedHoleNumber]);

  const activeHoleIndex = useMemo(() => {
    if (!scorecard || selectedHoleNumber === null) return -1;
    return scorecard.holes.findIndex((h) => h.hole_number === selectedHoleNumber);
  }, [scorecard, selectedHoleNumber]);

  const firstPending = scorecard?.pending_suggestions[0] ?? null;
  const firstPendingPrompt = useMemo(
    () => (firstPending ? describeSuggestionPrompt(firstPending, eventsById) : null),
    [firstPending, eventsById],
  );

  const openHoleDetail = (holeNumber: number) => {
    setSelectedHoleNumber(holeNumber);
    setSelectedEventId(null);
    setActiveView("hole");
    setActionBanner(null);
  };

  return (
    <main className="min-h-screen bg-stone-100 text-stone-950 overflow-x-hidden">
      <header className="bg-emerald-950 text-white px-4 pt-5 pb-4 shadow-md">
        <div className="max-w-2xl mx-auto space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold tracking-wider text-emerald-300">
                Golf Tracker
              </p>
              <div className="flex flex-wrap items-center gap-2 mt-0.5">
                <h1 className="text-2xl font-bold tracking-tight">成績</h1>
                {isDemoMode && (
                  <span
                    data-testid="demo-badge"
                    className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-amber-400 text-stone-950"
                  >
                    {DEMO_SCORECARD_BADGE}
                  </span>
                )}
              </div>
            </div>

            <nav aria-label="主要導覽" className="flex flex-wrap items-center justify-end gap-1.5">
              <Link
                href="/"
                className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                刷標籤
              </Link>
              <Link
                href="/map"
                className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                衛星地圖
              </Link>
              <Link
                href="/clubs"
                className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                我的球桿
              </Link>
              <Link
                href="/events"
                className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                事件
              </Link>
              {!isDemoMode && authState === "authenticated" && (
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-900 border border-emerald-700 text-emerald-100 text-xs font-semibold cursor-pointer"
                >
                  登出
                </button>
              )}
            </nav>
          </div>

          {isDemoMode && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-400/15 border border-amber-400/50 px-3 py-2 text-xs text-amber-100">
              <span>
                <strong className="text-amber-300">{DEMO_SCORECARD_BADGE}</strong>
                ：目前使用虛構球場與假資料，不呼叫伺服器、不寫入資料庫，重新整理即還原。
              </span>
              <Link
                href="/scorecard"
                className="inline-flex items-center min-h-[44px] px-2 underline underline-offset-2 font-bold text-amber-200 hover:text-white shrink-0"
              >
                切換正式模式
              </Link>
            </div>
          )}
        </div>
      </header>

      <div className="max-w-2xl mx-auto px-3 py-4 space-y-4">
        {isOffline && !isDemoMode && (
          <div
            role="alert"
            data-testid="offline-banner"
            className="rounded-2xl bg-amber-50 border border-amber-400 px-4 py-3 text-sm text-amber-950 font-semibold"
          >
            目前沒有網路連線。成績需要連線讀取與儲存，請恢復網路後再操作。
          </div>
        )}

        {actionBanner && (
          <div
            role={actionBanner.kind === "success" ? "status" : "alert"}
            data-testid={`action-banner-${actionBanner.kind}`}
            className={`rounded-2xl px-4 py-3 text-sm font-semibold border ${
              actionBanner.kind === "success"
                ? "bg-emerald-50 border-emerald-300 text-emerald-950"
                : actionBanner.kind === "offline"
                  ? "bg-amber-50 border-amber-400 text-amber-950"
                  : "bg-red-50 border-red-300 text-red-900"
            }`}
          >
            {actionBanner.text}
          </div>
        )}

        {authState === "loading" && (
          <div className="bg-white rounded-2xl p-5 border border-stone-200 text-base text-stone-700">
            正在載入球局與成績…
          </div>
        )}

        {authState === "error" && (
          <section
            role="alert"
            data-testid="page-error-panel"
            className="bg-white rounded-2xl p-5 shadow-sm border border-red-200 space-y-3"
          >
            <h2 className="text-lg font-bold text-red-900">
              {pageError?.kind === "offline"
                ? "目前沒有網路連線"
                : pageError?.kind === "server"
                  ? "伺服器暫時發生錯誤"
                  : "無法載入成績資料"}
            </h2>
            <p className="text-sm text-stone-700">
              {pageError?.message ?? "無法連線至伺服器，請稍後再試。"}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void loadRoundsList()}
                className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer"
              >
                重新嘗試
              </button>
              <Link
                href="/scorecard?demo=1"
                className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl bg-amber-100 text-amber-950 text-sm font-bold"
              >
                開啟示範模式
              </Link>
            </div>
          </section>
        )}

        {authState === "unauthenticated" && !isDemoMode && (
          <section
            data-testid="login-panel"
            className="bg-white rounded-3xl p-5 shadow-sm border border-stone-200 max-w-md mx-auto space-y-4"
          >
            <h2 className="text-xl font-bold text-stone-950">請先登入檢視成績</h2>
            {reauthNotice && (
              <div
                role="alert"
                className="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 text-sm text-amber-950 font-semibold"
              >
                {reauthNotice}
              </div>
            )}
            <p className="text-sm text-stone-700">
              正式成績受密碼保護；也可以先用示範模式體驗球局清單、成績卡、待確認建議與單洞檢視。
            </p>
            <form onSubmit={handleLogin} className="space-y-3">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="請輸入網頁登入密碼"
                autoComplete="current-password"
                className="w-full min-h-[48px] px-4 rounded-xl border border-stone-300 text-base bg-stone-50"
              />
              {loginError && (
                <p role="alert" className="text-sm font-semibold text-red-700">
                  {loginError}
                </p>
              )}
              <button
                type="submit"
                disabled={loginBusy}
                className="w-full min-h-[48px] rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-base font-bold cursor-pointer"
              >
                {loginBusy ? "登入中…" : "登入"}
              </button>
            </form>
            <Link
              href="/scorecard?demo=1"
              className="w-full inline-flex items-center justify-center min-h-[44px] rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-sm font-bold"
            >
              先看示範資料（免登入）
            </Link>
          </section>
        )}

        {/* ==================== 視圖 1：球局清單 ==================== */}
        {authState === "authenticated" && activeView === "list" && (
          <section aria-label="球局清單" className="space-y-3" data-testid="rounds-list-view">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-stone-900">球局清單</h2>
              <button
                type="button"
                onClick={() => void loadRoundsList()}
                disabled={loadingScorecard}
                className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl bg-white border border-stone-300 text-stone-800 text-sm font-bold cursor-pointer"
              >
                重新整理
              </button>
            </div>

            {roundsData && roundsData.unknown_time_event_count > 0 && (
              <div className="rounded-2xl bg-stone-200/80 px-4 py-3 text-xs text-stone-800">
                另有 <strong>{roundsData.unknown_time_event_count}</strong> 筆沒有時間紀錄的感應，無法歸入球局。
              </div>
            )}

            {roundsData && roundsData.rounds.length === 0 ? (
              <div className="bg-white rounded-2xl p-6 border border-stone-200 text-center space-y-3">
                <p className="text-base font-bold text-stone-800">目前還沒有球局紀錄</p>
                <p className="text-sm text-stone-600">
                  先到刷標籤頁感應並上傳擊球紀錄，或開啟示範模式體驗成績卡。
                </p>
                <Link
                  href="/scorecard?demo=1"
                  className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-xl bg-amber-100 text-amber-950 text-sm font-bold"
                >
                  查看示範資料
                </Link>
              </div>
            ) : (
              <ul className="space-y-3">
                {(roundsData?.rounds ?? []).map((round) => {
                  const isTwoLoop = round.provisional_reasons.some(
                    (r) => r.code === "repeated_holes",
                  );
                  return (
                    <li key={round.round_id}>
                      <button
                        type="button"
                        data-testid={`round-card-${round.round_id}`}
                        onClick={() => void loadRoundScorecard(round.round_id)}
                        className="w-full text-left bg-white hover:bg-emerald-50/40 active:bg-emerald-50 rounded-2xl p-4 border border-stone-200 shadow-sm space-y-2.5 cursor-pointer min-h-[44px]"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <p className="text-xs font-semibold text-stone-500">
                              {formatTaipeiDateRange(
                                round.started_at,
                                round.ended_at,
                                round.local_date,
                                round.spans_multiple_days,
                              )}
                            </p>
                            <h3 className="text-base font-bold text-stone-950 break-words">
                              {round.course_name ?? round.course_message ?? "沒有這座球場的資料"}
                            </h3>
                          </div>

                          <div className="text-right shrink-0">
                            <p className="text-2xl font-extrabold text-emerald-900 leading-none">
                              {formatScoreCell(round.total_strokes)}
                              {round.total_strokes !== null && (
                                <span className="text-xs font-semibold text-stone-600 ml-0.5">
                                  桿
                                </span>
                              )}
                            </p>
                            <p className="text-xs font-bold text-stone-600 mt-1">
                              差 {formatToPar(round.to_par)}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                          <span className="px-2.5 py-1 rounded-full bg-stone-100 text-stone-800">
                            已記 {round.holes_played} 洞
                          </span>
                          <span className="px-2.5 py-1 rounded-full bg-stone-100 text-stone-800">
                            推桿 {formatScoreCell(round.total_putts)}
                          </span>
                          <span className="px-2.5 py-1 rounded-full bg-stone-100 text-stone-800">
                            罰桿 {formatScoreCell(round.total_penalties)}
                          </span>
                          {round.pending_count > 0 && (
                            <span className="px-2.5 py-1 rounded-full bg-amber-400 text-stone-950 font-bold">
                              待確認 {round.pending_count} 筆
                            </span>
                          )}
                          {round.is_provisional && (
                            <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-950 border border-amber-300 font-bold">
                              暫定
                            </span>
                          )}
                          {isTwoLoop && (
                            <span className="px-2.5 py-1 rounded-full bg-orange-100 text-orange-950 border border-orange-300 font-bold">
                              這是兩圈加總
                            </span>
                          )}
                        </div>

                        {round.is_provisional && round.provisional_reasons.length > 0 && (
                          <p className="text-xs text-amber-900 bg-amber-50 rounded-xl px-3 py-2 border border-amber-200">
                            暫定原因：{round.provisional_reasons.map((r) => r.label).join("；")}
                          </p>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {/* ==================== 視圖 2：單場成績卡 ==================== */}
        {authState === "authenticated" && activeView === "scorecard" && scorecard && (
          <section aria-label="單場成績卡" className="space-y-4" data-testid="scorecard-detail-view">
            {/* 頂部返回列 */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveView("list");
                  setActionBanner(null);
                }}
                className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
              >
                ← 球局清單
              </button>
              <button
                type="button"
                disabled={loadingScorecard}
                onClick={() => void loadRoundScorecard(scorecard.round_id, { keepView: true })}
                className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-white border border-stone-300 text-stone-800 text-sm font-bold cursor-pointer"
              >
                {loadingScorecard ? "更新中…" : "重新整理"}
              </button>
            </div>

            {/* 球局標題摘要卡 */}
            <div className="bg-white rounded-2xl p-4 border border-stone-200 shadow-sm space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-stone-500">
                    {formatTaipeiDateRange(
                      scorecard.started_at,
                      scorecard.ended_at,
                      scorecard.local_date,
                      scorecard.spans_multiple_days,
                    )}
                  </p>
                  <h2 className="text-lg font-bold text-stone-950 break-words mt-0.5">
                    {scorecard.course?.name ?? scorecard.course_message ?? "沒有這座球場的資料"}
                  </h2>
                </div>
                {scorecard.is_provisional && (
                  <span
                    data-testid="provisional-badge"
                    className="shrink-0 px-3 py-1 rounded-full bg-amber-100 border border-amber-400 text-amber-950 text-xs font-extrabold"
                  >
                    暫定
                  </span>
                )}
              </div>

              <div className="grid grid-cols-4 gap-2 pt-1 text-center">
                <div className="rounded-xl bg-emerald-50 p-2">
                  <p className="text-[11px] text-emerald-900 font-semibold">總桿</p>
                  <p className="text-xl font-extrabold text-emerald-950">
                    {formatScoreCell(scorecard.summary.total.strokes)}
                  </p>
                </div>
                <div className="rounded-xl bg-stone-100 p-2">
                  <p className="text-[11px] text-stone-600 font-semibold">標準桿差</p>
                  <p className="text-xl font-extrabold text-stone-950">
                    {formatToPar(scorecard.summary.total.to_par)}
                  </p>
                </div>
                <div className="rounded-xl bg-stone-100 p-2">
                  <p className="text-[11px] text-stone-600 font-semibold">推桿</p>
                  <p className="text-xl font-extrabold text-stone-950">
                    {formatScoreCell(scorecard.summary.total.putts)}
                  </p>
                </div>
                <div className="rounded-xl bg-stone-100 p-2">
                  <p className="text-[11px] text-stone-600 font-semibold">罰桿</p>
                  <p className="text-xl font-extrabold text-stone-950">
                    {formatScoreCell(scorecard.summary.total.penalties)}
                  </p>
                </div>
              </div>
            </div>

            {/* 9 洞連打兩圈特別提示 */}
            {hasRepeatedHolesWarning(scorecard) && (
              <div
                role="status"
                data-testid="two-loops-banner"
                className="rounded-2xl bg-orange-50 border-2 border-orange-400 p-4 space-y-1 text-orange-950"
              >
                <p className="text-base font-extrabold">這是兩圈加總</p>
                <p className="text-sm">
                  這場球局有球洞重複打到多圈（例如 9 洞球場連打兩圈），目前成績卡顯示的是兩圈加總桿數，本系統不會自動拆成兩張成績卡。
                </p>
              </div>
            )}

            {/* ① 「待確認」放最上面，一次處理一筆 */}
            {firstPending && firstPendingPrompt && (
              <section
                aria-label="待確認建議"
                data-testid="pending-suggestion-card"
                className="rounded-2xl bg-amber-50 border-2 border-amber-400 p-4 shadow-sm space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-1 rounded-full bg-amber-400 text-stone-950 text-xs font-extrabold">
                    待確認（第 1 筆，共 {scorecard.pending_suggestions.length} 筆）
                  </span>
                  {firstPending.hole_number && (
                    <span className="text-xs font-bold text-amber-950">
                      第 {firstPending.hole_number} 洞
                    </span>
                  )}
                </div>

                <h3 className="text-base font-extrabold text-stone-950">
                  {firstPendingPrompt.title}
                </h3>
                <p className="text-sm text-stone-800">{firstPendingPrompt.detail}</p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={actionBusy}
                    data-testid="suggestion-accept-btn"
                    onClick={() => handleResolveSuggestion(firstPending, "accept")}
                    className="w-full min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-bold cursor-pointer"
                  >
                    {firstPendingPrompt.acceptLabel}
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    data-testid="suggestion-reject-btn"
                    onClick={() => handleResolveSuggestion(firstPending, "reject")}
                    className="w-full min-h-[44px] px-4 rounded-xl bg-white border border-stone-400 hover:bg-stone-100 disabled:opacity-60 text-stone-900 text-sm font-bold cursor-pointer"
                  >
                    {firstPendingPrompt.rejectLabel}
                  </button>
                </div>
              </section>
            )}

            {/* 已處理建議（可查看與還原） */}
            {scorecard.resolved_suggestions.length > 0 && (
              <section className="bg-white rounded-2xl border border-stone-200 overflow-hidden">
                <button
                  type="button"
                  data-testid="toggle-resolved-btn"
                  onClick={() => setShowResolvedSuggestions((v) => !v)}
                  className="w-full min-h-[44px] px-4 py-3 flex items-center justify-between text-sm font-bold text-stone-800 cursor-pointer"
                >
                  <span>已處理建議（{scorecard.resolved_suggestions.length} 筆，可查看與還原）</span>
                  <span>{showResolvedSuggestions ? "收起 ▲" : "展開 ▼"}</span>
                </button>
                {showResolvedSuggestions && (
                  <ul className="divide-y divide-stone-200 border-t border-stone-200">
                    {scorecard.resolved_suggestions.map((item) => {
                      const prompt = describeSuggestionPrompt(item, eventsById);
                      return (
                        <li
                          key={`${item.suggestion_type}-${item.target_event_id}-${item.paired_event_id}`}
                          className="p-3.5 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                                item.status === "accepted"
                                  ? "bg-emerald-100 text-emerald-900"
                                  : "bg-stone-200 text-stone-800"
                              }`}
                            >
                              {item.status === "accepted" ? "已隱藏前一筆／暫定球" : "已保留兩筆"}
                            </span>
                            {item.hole_number && (
                              <span className="text-xs font-semibold text-stone-500">
                                第 {item.hole_number} 洞
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-stone-700">{prompt.detail}</p>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleResolveSuggestion(item, "reset")}
                            className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 text-stone-900 text-xs font-bold cursor-pointer"
                          >
                            還原為待確認
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}

            {/* ② 暫定原因白話列表 */}
            {scorecard.is_provisional && scorecard.provisional_reasons.length > 0 && (
              <section
                aria-label="暫定原因"
                data-testid="provisional-reasons-card"
                className="rounded-2xl bg-amber-50/70 border border-amber-300 p-4 space-y-2"
              >
                <h3 className="text-sm font-extrabold text-amber-950">
                  為什麼標示「暫定」？
                </h3>
                <ul className="list-disc pl-5 space-y-1.5 text-sm text-amber-950">
                  {scorecard.provisional_reasons.map((reason) => (
                    <li key={reason.code}>
                      {describeProvisionalReason(reason, scorecard.course?.hole_count ?? null)}
                    </li>
                  ))}
                </ul>
                {scorecard.unbound_tags.length > 0 && (
                  <Link
                    href="/clubs"
                    className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl bg-amber-200 hover:bg-amber-300 text-amber-950 text-xs font-bold"
                  >
                    前往「我的球桿」綁定未綁定貼紙 →
                  </Link>
                )}
              </section>
            )}

            {/* ③ 「有幾筆未計入」入口，可點進去改洞號 */}
            <section
              aria-label="未計入紀錄入口"
              data-testid="unaccounted-entry-card"
              className="bg-white rounded-2xl border border-stone-200 p-4 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="space-y-0.5 min-w-0">
                <p className="text-sm font-extrabold text-stone-950">
                  有 {unaccounted.all.length} 筆未計入
                </p>
                <p className="text-xs text-stone-600">
                  不確定 {unaccounted.uncertain.length} 筆 · 洞外 {unaccounted.offCourse.length} 筆 ·
                  未綁定 {unaccounted.unbound.length} 筆
                  {hiddenEvents.length > 0 ? ` · 已隱藏 ${hiddenEvents.length} 筆` : ""}
                </p>
              </div>
              <button
                type="button"
                data-testid="open-unaccounted-btn"
                onClick={() => {
                  setActiveView("unaccounted");
                  setActionBanner(null);
                }}
                className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer shrink-0"
              >
                查看並改洞號 →
              </button>
            </section>

            {/* ④ 成績卡主表（前九、後九、總計；點擊任一洞進入單洞檢視） */}
            <section
              aria-label="逐洞成績表"
              className="bg-white rounded-2xl border border-stone-200 shadow-sm overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-stone-50 border-b border-stone-200 flex items-center justify-between">
                <h3 className="text-sm font-bold text-stone-900">成績卡（點擊任一洞查看地圖與加減桿）</h3>
              </div>

              <table className="w-full table-fixed text-center border-collapse text-sm">
                <thead>
                  <tr className="bg-emerald-950 text-emerald-100 text-xs">
                    <th className="py-2.5 w-[18%]">洞</th>
                    <th className="py-2.5 w-[15%]">Par</th>
                    <th className="py-2.5 w-[18%]">桿數</th>
                    <th className="py-2.5 w-[15%]">推桿</th>
                    <th className="py-2.5 w-[15%]">罰桿</th>
                    <th className="py-2.5 w-[19%]">標準桿差</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200">
                  {front9Holes.map((hole) => (
                    <tr
                      key={hole.hole_number}
                      data-testid={`hole-row-${hole.hole_number}`}
                      onClick={() => openHoleDetail(hole.hole_number)}
                      className="hover:bg-emerald-50 active:bg-emerald-100 cursor-pointer"
                    >
                      <td className="py-3 font-extrabold text-emerald-900">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openHoleDetail(hole.hole_number);
                          }}
                          className="w-full min-h-[44px] inline-flex items-center justify-center font-extrabold text-emerald-900 cursor-pointer"
                        >
                          {hole.hole_number}
                        </button>
                      </td>
                      <td className="py-3 text-stone-600">{formatScoreCell(hole.par)}</td>
                      <td className="py-3 font-extrabold text-stone-950">
                        {formatScoreCell(hole.strokes)}
                        {hole.has_manual_adjustment && (
                          <span className="ml-0.5 text-[10px] font-bold text-amber-700">
                            ({hole.manual_delta > 0 ? `+${hole.manual_delta}` : hole.manual_delta})
                          </span>
                        )}
                      </td>
                      <td className="py-3 text-stone-700">{formatScoreCell(hole.putts)}</td>
                      <td className="py-3 text-stone-700">
                        {hole.has_record ? hole.penalty_strokes : "—"}
                      </td>
                      <td className="py-3 font-bold text-stone-900">
                        {formatToPar(hole.to_par)}
                      </td>
                    </tr>
                  ))}

                  {front9Holes.length > 0 && (
                    <tr className="bg-emerald-50/80 font-extrabold text-emerald-950">
                      <td className="py-2.5">前九</td>
                      <td className="py-2.5">
                        {formatScoreCell(
                          scorecard.summary.front9.played_par ?? scorecard.summary.front9.course_par,
                        )}
                      </td>
                      <td className="py-2.5">{formatScoreCell(scorecard.summary.front9.strokes)}</td>
                      <td className="py-2.5">{formatScoreCell(scorecard.summary.front9.putts)}</td>
                      <td className="py-2.5">
                        {formatScoreCell(scorecard.summary.front9.penalties)}
                      </td>
                      <td className="py-2.5">{formatToPar(scorecard.summary.front9.to_par)}</td>
                    </tr>
                  )}

                  {back9Holes.map((hole) => (
                    <tr
                      key={hole.hole_number}
                      data-testid={`hole-row-${hole.hole_number}`}
                      onClick={() => openHoleDetail(hole.hole_number)}
                      className="hover:bg-emerald-50 active:bg-emerald-100 cursor-pointer"
                    >
                      <td className="py-3 font-extrabold text-emerald-900">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openHoleDetail(hole.hole_number);
                          }}
                          className="w-full min-h-[44px] inline-flex items-center justify-center font-extrabold text-emerald-900 cursor-pointer"
                        >
                          {hole.hole_number}
                        </button>
                      </td>
                      <td className="py-3 text-stone-600">{formatScoreCell(hole.par)}</td>
                      <td className="py-3 font-extrabold text-stone-950">
                        {formatScoreCell(hole.strokes)}
                        {hole.has_manual_adjustment && (
                          <span className="ml-0.5 text-[10px] font-bold text-amber-700">
                            ({hole.manual_delta > 0 ? `+${hole.manual_delta}` : hole.manual_delta})
                          </span>
                        )}
                      </td>
                      <td className="py-3 text-stone-700">{formatScoreCell(hole.putts)}</td>
                      <td className="py-3 text-stone-700">
                        {hole.has_record ? hole.penalty_strokes : "—"}
                      </td>
                      <td className="py-3 font-bold text-stone-900">
                        {formatToPar(hole.to_par)}
                      </td>
                    </tr>
                  ))}

                  {back9Holes.length > 0 && (
                    <tr className="bg-emerald-50/80 font-extrabold text-emerald-950">
                      <td className="py-2.5">後九</td>
                      <td className="py-2.5">
                        {formatScoreCell(
                          scorecard.summary.back9.played_par ?? scorecard.summary.back9.course_par,
                        )}
                      </td>
                      <td className="py-2.5">{formatScoreCell(scorecard.summary.back9.strokes)}</td>
                      <td className="py-2.5">{formatScoreCell(scorecard.summary.back9.putts)}</td>
                      <td className="py-2.5">
                        {formatScoreCell(scorecard.summary.back9.penalties)}
                      </td>
                      <td className="py-2.5">{formatToPar(scorecard.summary.back9.to_par)}</td>
                    </tr>
                  )}

                  <tr className="bg-emerald-900 text-white font-extrabold">
                    <td className="py-3">總計</td>
                    <td className="py-3">
                      {formatScoreCell(
                        scorecard.summary.total.played_par ?? scorecard.summary.total.course_par,
                      )}
                    </td>
                    <td className="py-3">{formatScoreCell(scorecard.summary.total.strokes)}</td>
                    <td className="py-3">{formatScoreCell(scorecard.summary.total.putts)}</td>
                    <td className="py-3">{formatScoreCell(scorecard.summary.total.penalties)}</td>
                    <td className="py-3">{formatToPar(scorecard.summary.total.to_par)}</td>
                  </tr>
                </tbody>
              </table>
            </section>
          </section>
        )}

        {/* ==================== 視圖 3：單洞地圖與每一桿 ==================== */}
        {authState === "authenticated" && activeView === "hole" && scorecard && activeHole && (
          <section aria-label="單洞地圖與每一桿" className="space-y-4" data-testid="hole-detail-view">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveView("scorecard");
                  setActionBanner(null);
                }}
                className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
              >
                ← 成績卡
              </button>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={activeHoleIndex <= 0}
                  onClick={() => {
                    if (activeHoleIndex > 0) {
                      openHoleDetail(scorecard.holes[activeHoleIndex - 1].hole_number);
                    }
                  }}
                  className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-white border border-stone-300 disabled:opacity-40 text-stone-900 text-xs font-bold cursor-pointer"
                >
                  上一洞
                </button>
                <button
                  type="button"
                  disabled={activeHoleIndex < 0 || activeHoleIndex >= scorecard.holes.length - 1}
                  onClick={() => {
                    if (activeHoleIndex >= 0 && activeHoleIndex < scorecard.holes.length - 1) {
                      openHoleDetail(scorecard.holes[activeHoleIndex + 1].hole_number);
                    }
                  }}
                  className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-white border border-stone-300 disabled:opacity-40 text-stone-900 text-xs font-bold cursor-pointer"
                >
                  下一洞
                </button>
              </div>
            </div>

            {/* 單洞桿數與手動加減桿卡 */}
            <div className="bg-white rounded-2xl p-4 border border-stone-200 shadow-sm space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-xl font-extrabold text-stone-950">
                    第 {activeHole.hole_number} 洞
                  </h2>
                  <p className="text-xs text-stone-600">
                    標準桿 {formatScoreCell(activeHole.par)} · 球桿 {activeHole.club_strokes} · 推桿{" "}
                    {formatScoreCell(activeHole.putts)} · 罰桿 {activeHole.penalty_strokes}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-2xl font-extrabold text-emerald-900">
                    {formatScoreCell(activeHole.strokes)}
                    {activeHole.strokes !== null && (
                      <span className="text-xs font-semibold text-stone-600 ml-0.5">桿</span>
                    )}
                  </p>
                  <p className="text-xs font-bold text-stone-600">
                    差 {formatToPar(activeHole.to_par)}
                  </p>
                </div>
              </div>

              <div className="pt-2 border-t border-stone-200 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-stone-700">
                  手動調整：
                  <strong className="ml-1 text-stone-950">
                    {activeHole.manual_delta === 0
                      ? "無"
                      : activeHole.manual_delta > 0
                        ? `+${activeHole.manual_delta} 桿`
                        : `${activeHole.manual_delta} 桿`}
                  </strong>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={actionBusy}
                    data-testid="hole-stroke-minus-btn"
                    onClick={() => handleHoleStrokeDeltaStep(activeHole, -1)}
                    className="min-w-[44px] min-h-[44px] px-3 rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 text-stone-950 text-base font-extrabold cursor-pointer"
                  >
                    -1
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    data-testid="hole-stroke-plus-btn"
                    onClick={() => handleHoleStrokeDeltaStep(activeHole, +1)}
                    className="min-w-[44px] min-h-[44px] px-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-base font-extrabold cursor-pointer"
                  >
                    +1
                  </button>
                  {activeHole.has_manual_adjustment && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      data-testid="hole-stroke-reset-btn"
                      onClick={() => handleHoleStrokeReset(activeHole)}
                      className="min-h-[44px] px-3 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-xs font-bold cursor-pointer"
                    >
                      還原桿數
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* 單洞地圖 */}
            <HoleMapPanel
              hole={activeHole}
              holeEvents={activeHoleEvents}
              selectedEventId={selectedEventId}
              onSelectEvent={setSelectedEventId}
              courseAttribution={scorecard.course?.attribution ?? null}
            />

            {/* 該洞每一桿明細 */}
            <section className="space-y-2.5">
              <h3 className="text-base font-bold text-stone-900">
                本洞每一桿（{activeHoleEvents.length} 筆）
              </h3>
              {activeHoleEvents.length === 0 ? (
                <div className="bg-white rounded-2xl p-4 border border-stone-200 text-sm text-stone-600">
                  這一洞目前沒有感應紀錄（顯示為「—」）。如果是整洞漏刷，可使用上方「+1」手動補記桿數。
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {activeHoleEvents.map((ev, idx) => (
                    <li
                      key={ev.id}
                      data-testid={`shot-item-${ev.id}`}
                      className={`bg-white rounded-2xl p-3.5 border space-y-2.5 ${
                        selectedEventId === ev.id
                          ? "border-emerald-600 ring-2 ring-emerald-200"
                          : "border-stone-200"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-extrabold text-stone-950">
                            #{idx + 1} · {getShotDisplayName(ev)}
                          </p>
                          <p className="text-xs text-stone-500 mt-0.5">
                            {formatTaipeiTime(ev.utc_time)} ·{" "}
                            {ev.is_hole_overridden
                              ? "已手動指定洞號"
                              : ev.inferred_without_location
                                ? "無定位依前後推估"
                                : "自動分洞"}
                            {!ev.counts_as_stroke && " · 目前不計桿"}
                          </p>
                        </div>
                        {ev.tag_kind === "penalty" && (
                          <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-900 text-xs font-bold">
                            罰桿 +1
                          </span>
                        )}
                        {ev.tag_kind === null && (
                          <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 text-xs font-bold">
                            未綁定
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                          <span>改洞號</span>
                          <select
                            aria-label={`變更第 ${idx + 1} 筆的洞號`}
                            disabled={actionBusy}
                            value={ev.effective_hole ?? ""}
                            onChange={(e) => {
                              const val = Number.parseInt(e.target.value, 10);
                              if (Number.isInteger(val) && val >= 1 && val <= 18) {
                                handleHoleOverride(ev.id, { action: "set", hole_number: val });
                              }
                            }}
                            className="min-h-[44px] px-2.5 rounded-xl border border-stone-300 bg-stone-50 text-sm font-bold text-stone-900"
                          >
                            {ALL_HOLE_OPTIONS.map((num) => (
                              <option key={num} value={num}>
                                第 {num} 洞
                              </option>
                            ))}
                          </select>
                        </label>

                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() =>
                            handleHoleOverride(ev.id, { action: "set", hole_number: 0 })
                          }
                          className="min-h-[44px] px-3 rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 text-stone-900 text-xs font-bold cursor-pointer"
                        >
                          設為不計
                        </button>

                        {ev.is_hole_overridden && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleHoleOverride(ev.id, { action: "reset" })}
                            className="min-h-[44px] px-3 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-xs font-bold cursor-pointer"
                          >
                            還原洞號
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => handleToggleEventVisibility(ev, "hide")}
                          className="min-h-[44px] px-3 rounded-xl bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-semibold cursor-pointer"
                        >
                          隱藏此筆
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </section>
        )}

        {/* ==================== 視圖 3b：未計入與已隱藏紀錄 ==================== */}
        {authState === "authenticated" && activeView === "unaccounted" && scorecard && (
          <section
            aria-label="未計入紀錄"
            className="space-y-4"
            data-testid="unaccounted-list-view"
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveView("scorecard");
                  setActionBanner(null);
                }}
                className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
              >
                ← 成績卡
              </button>
              <span className="text-sm font-bold text-stone-700">
                未計入 {unaccounted.all.length} 筆
              </span>
            </div>

            {unaccounted.all.length === 0 ? (
              <div className="bg-white rounded-2xl p-5 border border-stone-200 text-sm text-stone-700">
                目前沒有未計入的感應紀錄。
              </div>
            ) : (
              <ul className="space-y-2.5">
                {unaccounted.all.map((ev) => {
                  const statusLabel =
                    ev.effective_hole === null
                      ? "不確定洞號"
                      : ev.effective_hole === 0
                        ? "洞外／設為不計"
                        : "未綁定貼紙（不計桿）";
                  return (
                    <li
                      key={ev.id}
                      data-testid={`unaccounted-item-${ev.id}`}
                      className="bg-white rounded-2xl p-4 border border-stone-200 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-extrabold text-stone-950">
                            {getShotDisplayName(ev)}
                          </p>
                          <p className="text-xs text-stone-500 mt-0.5">
                            {formatTaipeiTime(ev.utc_time)} · {statusLabel}
                          </p>
                        </div>
                        <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-950 text-xs font-bold shrink-0">
                          {statusLabel}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                          <span>指定洞號</span>
                          <select
                            aria-label={`為 ${getShotDisplayName(ev)} 指定洞號`}
                            disabled={actionBusy}
                            value={
                              ev.effective_hole !== null && ev.effective_hole >= 1
                                ? String(ev.effective_hole)
                                : ""
                            }
                            onChange={(e) => {
                              const val = Number.parseInt(e.target.value, 10);
                              if (Number.isInteger(val) && val >= 1 && val <= 18) {
                                handleHoleOverride(ev.id, { action: "set", hole_number: val });
                              }
                            }}
                            className="min-h-[44px] px-2.5 rounded-xl border border-stone-300 bg-stone-50 text-sm font-bold text-stone-900"
                          >
                            <option value="">請選擇洞號…</option>
                            {ALL_HOLE_OPTIONS.map((num) => (
                              <option key={num} value={num}>
                                第 {num} 洞
                              </option>
                            ))}
                          </select>
                        </label>

                        {ev.effective_hole !== 0 && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              handleHoleOverride(ev.id, { action: "set", hole_number: 0 })
                            }
                            className="min-h-[44px] px-3 rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 text-stone-900 text-xs font-bold cursor-pointer"
                          >
                            設為不計
                          </button>
                        )}

                        {ev.is_hole_overridden && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => handleHoleOverride(ev.id, { action: "reset" })}
                            className="min-h-[44px] px-3 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-xs font-bold cursor-pointer"
                          >
                            還原自動分洞
                          </button>
                        )}

                        {ev.tag_kind === null && (
                          <Link
                            href={`/clubs?tag=${encodeURIComponent(ev.tag_uid)}`}
                            className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-700 text-white text-xs font-bold"
                          >
                            前往綁定球桿
                          </Link>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {/* 已隱藏紀錄（可還原顯示） */}
            {hiddenEvents.length > 0 && (
              <div className="bg-white rounded-2xl border border-stone-200 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowHiddenEvents((v) => !v)}
                  className="w-full min-h-[44px] px-4 py-3 flex items-center justify-between text-sm font-bold text-stone-800 cursor-pointer"
                >
                  <span>已隱藏感應（{hiddenEvents.length} 筆，可還原顯示）</span>
                  <span>{showHiddenEvents ? "收起 ▲" : "展開 ▼"}</span>
                </button>
                {showHiddenEvents && (
                  <ul className="divide-y divide-stone-200 border-t border-stone-200">
                    {hiddenEvents.map((ev) => (
                      <li
                        key={ev.id}
                        className="p-3.5 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <p className="text-sm font-bold text-stone-800">
                            {getShotDisplayName(ev)}
                          </p>
                          <p className="text-xs text-stone-500">
                            {formatTaipeiTime(ev.utc_time)}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => handleToggleEventVisibility(ev, "show")}
                          className="min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer"
                        >
                          還原顯示
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>
        )}

        <footer
          data-testid="osm-attribution-footer"
          className="pt-2 pb-6 text-center text-xs text-stone-500 space-y-1"
        >
          <p>球場路線資料：{OSM_ATTRIBUTION}</p>
        </footer>
      </div>
    </main>
  );
}
