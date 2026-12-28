"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import HoleMapPanel from "./HoleMapPanel";
import { penaltyStrokes } from "../lib/club-buttons.mjs";
import { MAP_ADJUST_TIMEOUT_MS, postEventAdjustment } from "../lib/map-client.mjs";
import { formatLocalTime } from "../lib/map-geometry.mjs";
import {
  fetchCourseMapDetail,
  fetchCourseMapsList,
  fetchRoundScorecard,
  fetchRoundsList,
  postEventHoleOverride,
  postRoundHoleStrokes,
  postSuggestionResolve,
  SCORECARD_FETCH_TIMEOUT_MS,
  SCORECARD_WRITE_TIMEOUT_MS,
  type CourseMapDetail,
  type CourseMapSummary,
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
  formatDateRange,
  formatToPar,
  getShotDisplayName,
  getUnaccountedEvents,
  hasRepeatedHolesWarning,
  OSM_ATTRIBUTION,
  PHOTO2_ATTRIBUTION,
} from "../lib/scorecard-logic.mjs";
import { fetchWithTimeout, LOGIN_TIMEOUT_MS } from "../lib/uploader.mjs";
import LangToggle from "./LangToggle";
import { useLang } from "./useLang";

type PageAuthState = "loading" | "authenticated" | "unauthenticated" | "error";
type ActiveView = "list" | "scorecard" | "hole" | "unaccounted" | "course_maps";

type CourseMapCacheEntry =
  | { status: "loading" }
  | { status: "ready"; data: CourseMapDetail }
  | { status: "error"; kind: string; message: string };

type BannerPlacement =
  | { area: "top" }
  | { area: "pending_suggestion" }
  | { area: "resolved_suggestion" }
  | { area: "hole_strokes" }
  | { area: "hole_shot"; eventId: number; fallbackIndex: number }
  | { area: "unaccounted_item"; eventId: number; fallbackIndex: number }
  | { area: "hidden_item"; eventId: number };

interface ActionBanner {
  id: number;
  kind: "success" | "offline" | "server" | "error";
  text: string;
  placement: BannerPlacement;
}

const ALL_HOLE_OPTIONS = Array.from({ length: 18 }, (_, i) => i + 1);

export default function ScorecardWorkspace() {
  const { t } = useLang();
  const searchParams = useSearchParams();
  const isDemoMode = searchParams.get("demo") === "1";

  const [authState, setAuthState] = useState<PageAuthState>(
    isDemoMode ? "authenticated" : "loading",
  );
  const [pageError, setPageError] = useState<{ kind: string; message: string } | null>(null);
  const [scorecardLoadError, setScorecardLoadError] = useState<{
    kind: string;
    message: string;
  } | null>(null);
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
  const [openingRoundId, setOpeningRoundId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionBanner, setActionBanner] = useState<ActionBanner | null>(null);
  const [isOffline, setIsOffline] = useState(false);

  // 球道圖記憶體快取（僅放記憶體，不寫入 localStorage／IndexedDB／SW；登出或 401 即清空）
  const courseMapCacheRef = useRef<Map<string, CourseMapCacheEntry>>(new Map());
  const courseMapFetchControllersRef = useRef<Map<string, AbortController>>(new Map());
  const courseMapsListFetchRef = useRef<AbortController | null>(null);
  const [courseMapTick, setCourseMapTick] = useState(0);
  const [courseMapsList, setCourseMapsList] = useState<CourseMapSummary[] | null>(null);
  const [courseMapsListLoading, setCourseMapsListLoading] = useState(false);
  const [courseMapsListError, setCourseMapsListError] = useState<{
    kind: string;
    message: string;
  } | null>(null);
  const [selectedCourseMapId, setSelectedCourseMapId] = useState<string | null>(null);
  const [browseHoleNumber, setBrowseHoleNumber] = useState<number>(1);

  const clearCourseMapMemoryCache = useCallback(() => {
    courseMapsListFetchRef.current?.abort();
    courseMapsListFetchRef.current = null;
    for (const ctrl of courseMapFetchControllersRef.current.values()) {
      ctrl.abort();
    }
    courseMapFetchControllersRef.current.clear();
    courseMapCacheRef.current.clear();
    setCourseMapsList(null);
    setCourseMapsListError(null);
    setCourseMapsListLoading(false);
    setSelectedCourseMapId(null);
    setBrowseHoleNumber(1);
    setCourseMapTick((t) => t + 1);
  }, []);

  const demoStoreRef = useRef<DemoScorecardStore | null>(null);
  const listFetchRef = useRef<AbortController | null>(null);
  const detailFetchRef = useRef<AbortController | null>(null);
  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const bannerSeqRef = useRef(0);
  const roundsListDirtyRef = useRef(false);
  const openingRoundIdRef = useRef<string | null>(null);
  const selectedRoundIdRef = useRef<string | null>(null);
  selectedRoundIdRef.current = selectedRoundId;
  const activeViewRef = useRef<ActiveView>("list");
  activeViewRef.current = activeView;
  const scorecardRef = useRef<RoundScorecard | null>(null);
  scorecardRef.current = scorecard;

  const setContextualBanner = useCallback(
    (
      kind: ActionBanner["kind"],
      text: string,
      placement: BannerPlacement = { area: "top" },
    ) => {
      bannerSeqRef.current += 1;
      setActionBanner({ id: bannerSeqRef.current, kind, text, placement });
    },
    [],
  );

  // 切換畫面（清單／成績卡／單洞／未計入／看球場圖）或上一洞／下一洞時，捲動回頁面頂端；
  // 同畫面內存檔或球道圖非同步載入完成後 viewScrollKey 不變，維持原捲動位置。
  const viewScrollKey =
    activeView === "hole"
      ? `hole:${selectedRoundId ?? ""}:${selectedHoleNumber ?? ""}`
      : activeView === "course_maps"
        ? `course_maps:${selectedCourseMapId ?? ""}:${browseHoleNumber}`
        : `${activeView}:${selectedRoundId ?? ""}`;
  const prevViewScrollKeyRef = useRef<string>(viewScrollKey);

  useEffect(() => {
    if (prevViewScrollKeyRef.current !== viewScrollKey) {
      prevViewScrollKeyRef.current = viewScrollKey;
      if (typeof window !== "undefined") {
        window.scrollTo(0, 0);
      }
    }
  }, [viewScrollKey]);

  // 確保就地顯示的操作提示一定在目前可視範圍內（若已在畫面內則完全不捲動）
  useEffect(() => {
    if (!actionBanner || typeof document === "undefined" || typeof window === "undefined") {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const el = document.querySelector('[data-action-banner="true"]');
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        el.scrollIntoView({ block: "nearest", behavior: "instant" as ScrollBehavior });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [actionBanner]);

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
      roundsListDirtyRef.current = false;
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
      clearCourseMapMemoryCache();
      setAuthState("unauthenticated");
      setRoundsData(null);
      setScorecard(null);
      return;
    }
    if (res.kind !== "ok") {
      // 若使用者正停留在已載入的成績卡／單洞畫面，清單失敗絕不可蓋掉已載入成績卡
      if (activeViewRef.current !== "list" && scorecardRef.current !== null) {
        return;
      }
      setPageError({ kind: res.kind, message: res.message });
      setAuthState("error");
      return;
    }
    roundsListDirtyRef.current = false;
    setRoundsData(res.data);
    setAuthState("authenticated");
  }, [isDemoMode]);

  const loadRoundScorecard = useCallback(
    async (roundId: string, options?: { keepView?: boolean; fromListClick?: boolean }) => {
      if (!roundId) {
        return false;
      }
      if (options?.fromListClick && openingRoundIdRef.current !== null) {
        return false;
      }

      if (isDemoMode) {
        if (!demoStoreRef.current) {
          demoStoreRef.current = createDemoScorecardStore();
        }
        const sc = demoStoreRef.current.getScorecard(roundId);
        if (!sc) {
          setContextualBanner("error", "找不到該場示範球局。", { area: "top" });
          return false;
        }
        setSelectedRoundId(sc.round_id);
        setScorecard(sc);
        setScorecardLoadError(null);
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

      if (options?.fromListClick) {
        openingRoundIdRef.current = roundId;
        setOpeningRoundId(roundId);
      }
      setLoadingScorecard(true);
      setScorecardLoadError(null);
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
          clearCourseMapMemoryCache();
          setAuthState("unauthenticated");
          setReauthNotice("登入已過期，請重新登入後再檢視最新成績。");
          setScorecard(null);
          return false;
        }
        if (res.kind !== "ok") {
          // 絕不把舊成績偽裝成新成績：切換別場失敗或目前無成績卡時，保留明確錯誤供重試或回清單
          if (selectedRoundIdRef.current !== roundId) {
            setScorecard(null);
          }
          setScorecardLoadError({ kind: res.kind, message: res.message });
          setContextualBanner(
            res.kind === "offline" ? "offline" : res.kind === "server" ? "server" : "error",
            res.message,
            { area: "top" },
          );
          return false;
        }
        setSelectedRoundId(res.scorecard.round_id);
        setScorecard(res.scorecard);
        setScorecardLoadError(null);
        if (!options?.keepView) {
          setActiveView("scorecard");
          setSelectedHoleNumber(null);
        }
        return true;
      } finally {
        if (detailSeqRef.current === seq) {
          setLoadingScorecard(false);
          if (options?.fromListClick) {
            openingRoundIdRef.current = null;
            setOpeningRoundId(null);
          }
        }
      }
    },
    [isDemoMode, setContextualBanner],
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
      courseMapsListFetchRef.current?.abort();
      for (const ctrl of courseMapFetchControllersRef.current.values()) {
        ctrl.abort();
      }
      courseMapFetchControllersRef.current.clear();
    };
  }, [loadRoundScorecard, loadRoundsList, searchParams]);

  // 依需求懶載入單座球場球道圖（每座球場只讀一次、僅放記憶體）
  const ensureCourseMapLoaded = useCallback(
    async (courseId: string, { forceRetry = false } = {}) => {
      if (!courseId) return;
      const existing = courseMapCacheRef.current.get(courseId);
      if (existing && (existing.status === "loading" || existing.status === "ready")) {
        return;
      }
      if (existing && existing.status === "error" && !forceRetry) {
        return;
      }

      if (isDemoMode) {
        if (!demoStoreRef.current) {
          demoStoreRef.current = createDemoScorecardStore();
        }
        const demoMap = demoStoreRef.current.getCourseMap(courseId);
        if (demoMap) {
          courseMapCacheRef.current.set(courseId, { status: "ready", data: demoMap });
        } else {
          courseMapCacheRef.current.set(courseId, {
            status: "error",
            kind: "client",
            message: "找不到此示範球場圖。",
          });
        }
        setCourseMapTick((t) => t + 1);
        return;
      }

      const controller = new AbortController();
      courseMapFetchControllersRef.current.get(courseId)?.abort();
      courseMapFetchControllersRef.current.set(courseId, controller);
      courseMapCacheRef.current.set(courseId, { status: "loading" });
      setCourseMapTick((t) => t + 1);

      const res = await fetchCourseMapDetail({
        courseId,
        fetchImpl: fetch,
        timeoutMs: SCORECARD_FETCH_TIMEOUT_MS,
        controller,
      });

      if (courseMapFetchControllersRef.current.get(courseId) === controller) {
        courseMapFetchControllersRef.current.delete(courseId);
      }
      if (res.kind === "aborted") {
        if (courseMapCacheRef.current.get(courseId)?.status === "loading") {
          courseMapCacheRef.current.delete(courseId);
          setCourseMapTick((t) => t + 1);
        }
        return;
      }
      if (res.kind === "unauthenticated") {
        clearCourseMapMemoryCache();
        setAuthState("unauthenticated");
        setReauthNotice("登入已過期，請重新登入後再查看球道圖與成績。");
        setScorecard(null);
        return;
      }
      if (res.kind !== "ok") {
        courseMapCacheRef.current.set(courseId, {
          status: "error",
          kind: res.kind,
          message: res.message,
        });
        setCourseMapTick((t) => t + 1);
        return;
      }
      courseMapCacheRef.current.set(courseId, { status: "ready", data: res.courseMap });
      setCourseMapTick((t) => t + 1);
    },
    [clearCourseMapMemoryCache, isDemoMode],
  );

  // 開啟單洞畫面時才觸發該場球場球道圖讀取（每座球場一次）
  const activeScorecardCourseId = scorecard?.course?.course_id ?? null;
  useEffect(() => {
    if (authState !== "authenticated" || activeView !== "hole" || !activeScorecardCourseId) {
      return;
    }
    void ensureCourseMapLoaded(activeScorecardCourseId);
  }, [activeScorecardCourseId, activeView, authState, ensureCourseMapLoaded]);

  // 載入「看球場圖」有外框的球場清單
  const loadCourseMapsList = useCallback(async () => {
    if (isDemoMode) {
      if (!demoStoreRef.current) {
        demoStoreRef.current = createDemoScorecardStore();
      }
      const list = demoStoreRef.current.getCourseMapsList().courses;
      setCourseMapsList(list);
      setCourseMapsListError(null);
      setCourseMapsListLoading(false);
      if (list.length > 0) {
        const nextId = selectedCourseMapId && list.some((c) => c.course_id === selectedCourseMapId)
          ? selectedCourseMapId
          : list[0].course_id;
        setSelectedCourseMapId(nextId);
        void ensureCourseMapLoaded(nextId);
      }
      return;
    }

    courseMapsListFetchRef.current?.abort();
    const controller = new AbortController();
    courseMapsListFetchRef.current = controller;
    setCourseMapsListLoading(true);
    setCourseMapsListError(null);

    const res = await fetchCourseMapsList({
      fetchImpl: fetch,
      timeoutMs: SCORECARD_FETCH_TIMEOUT_MS,
      controller,
    });
    if (res.kind === "aborted") {
      return;
    }
    setCourseMapsListLoading(false);
    if (res.kind === "unauthenticated") {
      clearCourseMapMemoryCache();
      setAuthState("unauthenticated");
      setReauthNotice("登入已過期，請重新登入後再查看球場圖。");
      setScorecard(null);
      return;
    }
    if (res.kind !== "ok") {
      setCourseMapsListError({ kind: res.kind, message: res.message });
      return;
    }
    const list = res.data.courses;
    setCourseMapsList(list);
    setCourseMapsListError(null);
    if (list.length > 0) {
      const nextId =
        selectedCourseMapId && list.some((c) => c.course_id === selectedCourseMapId)
          ? selectedCourseMapId
          : list[0].course_id;
      setSelectedCourseMapId(nextId);
      void ensureCourseMapLoaded(nextId);
    } else {
      setSelectedCourseMapId(null);
    }
  }, [clearCourseMapMemoryCache, ensureCourseMapLoaded, isDemoMode, selectedCourseMapId]);

  const handleOpenCourseMaps = useCallback(() => {
    setActionBanner(null);
    setBrowseHoleNumber(1);
    setActiveView("course_maps");
    void loadCourseMapsList();
  }, [loadCourseMapsList]);

  const handleSelectCourseMap = useCallback(
    (courseId: string) => {
      setSelectedCourseMapId(courseId);
      setBrowseHoleNumber(1);
      void ensureCourseMapLoaded(courseId);
    },
    [ensureCourseMapLoaded],
  );

  const handleReturnToList = useCallback(() => {
    detailFetchRef.current?.abort();
    openingRoundIdRef.current = null;
    setOpeningRoundId(null);
    setLoadingScorecard(false);
    setScorecardLoadError(null);
    setActionBanner(null);
    setActiveView("list");
    if (isDemoMode) {
      if (demoStoreRef.current) {
        setRoundsData(demoStoreRef.current.getRoundsList());
      }
      return;
    }
    // 僅於返回球局清單時才重抓清單（避免每次存檔都在背景重算全部球局）
    if (roundsListDirtyRef.current || !roundsData) {
      void loadRoundsList();
    }
  }, [isDemoMode, loadRoundsList, roundsData]);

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
        setPageError(null);
        setScorecardLoadError(null);

        // 若登入過期前正在檢視「看球場圖」，登入後直接重抓球場圖清單
        if (activeViewRef.current === "course_maps") {
          setAuthState("authenticated");
          roundsListDirtyRef.current = true;
          await loadCourseMapsList();
          return;
        }
        // 若登入過期前正在檢視特定球局，登入後直接重抓該場成績；若失敗則提供「重新嘗試」與「球局清單」按鈕
        if (selectedRoundIdRef.current && activeViewRef.current !== "list") {
          setAuthState("authenticated");
          roundsListDirtyRef.current = true;
          await loadRoundScorecard(selectedRoundIdRef.current, { keepView: true });
          return;
        }
        await loadRoundsList();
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
    clearCourseMapMemoryCache();
    openingRoundIdRef.current = null;
    setOpeningRoundId(null);
    try {
      await fetch("/api/v1/auth/logout", { method: "POST", credentials: "include" });
    } catch {
      // Ignore logout error.
    }
    setRoundsData(null);
    setScorecard(null);
    setSelectedRoundId(null);
    setScorecardLoadError(null);
    setActiveView("list");
    setAuthState("unauthenticated");
  };

  // 共用寫入後刷新：
  // - 失敗時絕不顯示已儲存、不改舊資料，提示顯示於目前操作處（畫面內可見且不遮住按鈕）。
  // - 成功時只重抓單場成績卡，並標記球局清單為待更新（返回清單時才重抓，不在背景蓋掉成績卡）。
  const runWriteAndRefresh = async (
    writeFn: () => Promise<
      { kind: "ok"; demoScorecard?: RoundScorecard } | { kind: string; message: string }
    >,
    successMessage: string,
    placement: BannerPlacement,
  ) => {
    if (!scorecard || actionBusy) {
      return;
    }
    setActionBusy(true);
    setActionBanner(null);
    try {
      const res = await writeFn();
      if (res.kind === "unauthenticated") {
        clearCourseMapMemoryCache();
        setAuthState("unauthenticated");
        setReauthNotice("登入已過期，剛才的變更尚未儲存，請重新登入後再試。");
        setScorecard(null);
        return;
      }
      if (res.kind !== "ok") {
        setContextualBanner(
          res.kind === "offline" ? "offline" : res.kind === "server" ? "server" : "error",
          "message" in res ? res.message : "儲存失敗，請稍後再試。",
          placement,
        );
        return;
      }

      if (isDemoMode && "demoScorecard" in res && res.demoScorecard) {
        setScorecard(res.demoScorecard);
        if (demoStoreRef.current) {
          setRoundsData(demoStoreRef.current.getRoundsList());
        }
        setContextualBanner("success", `${successMessage}（示範模式僅存於記憶體）`, placement);
        return;
      }

      roundsListDirtyRef.current = true;
      const refreshed = await loadRoundScorecard(scorecard.round_id, { keepView: true });
      if (refreshed) {
        setContextualBanner("success", successMessage, placement);
      } else {
        setContextualBanner(
          "server",
          "變更已送出，但讀取最新成績卡失敗，請按「重新整理」確認最新數字。",
          placement,
        );
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleResolveSuggestion = (
    suggestion: ScorecardSuggestion,
    action: SuggestionResolvePayload["action"],
    placement: BannerPlacement,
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
    void runWriteAndRefresh(
      async () => {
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
      },
      label,
      placement,
    );
  };

  const handleHoleOverride = (
    eventId: number,
    payload: HoleOverridePayload,
    placement: BannerPlacement,
  ) => {
    if (!scorecard) return;
    const label =
      payload.action === "reset"
        ? "已還原為自動分洞"
        : payload.hole_number === 0
          ? "已設為不計入成績"
          : `已改為第 ${payload.hole_number} 洞`;
    void runWriteAndRefresh(
      async () => {
        if (isDemoMode && demoStoreRef.current) {
          const demoRes = demoStoreRef.current.applyHoleOverride(
            scorecard.round_id,
            eventId,
            payload,
          );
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
      },
      label,
      placement,
    );
  };

  const handleHoleStrokeDeltaStep = (hole: ScorecardHole, deltaStep: number) => {
    if (!scorecard) return;
    const placement: BannerPlacement = { area: "hole_strokes" };
    const calc = computeNextStrokeAdjustmentPayload(hole, deltaStep);
    if (!calc.ok) {
      setContextualBanner("error", calc.reason, placement);
      return;
    }
    const label =
      calc.payload.action === "reset"
        ? `第 ${hole.hole_number} 洞桿數已還原`
        : `第 ${hole.hole_number} 洞手動調整為 ${calc.nextDelta > 0 ? `+${calc.nextDelta}` : calc.nextDelta} 桿`;
    void runWriteAndRefresh(
      async () => {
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
      },
      label,
      placement,
    );
  };

  const handleHoleStrokeReset = (hole: ScorecardHole) => {
    if (!scorecard) return;
    const payload: HoleStrokesPayload = { action: "reset" };
    void runWriteAndRefresh(
      async () => {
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
      },
      `第 ${hole.hole_number} 洞手動調整已還原`,
      { area: "hole_strokes" },
    );
  };

  const handleToggleEventVisibility = (
    ev: ScorecardEventItem,
    action: "hide" | "show",
    placement: BannerPlacement,
  ) => {
    if (!scorecard) return;
    const label = action === "hide" ? "已隱藏這筆感應" : "已還原顯示這筆感應";
    void runWriteAndRefresh(
      async () => {
        if (isDemoMode && demoStoreRef.current) {
          const demoRes = demoStoreRef.current.applyEventVisibility(
            scorecard.round_id,
            ev.id,
            action,
          );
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
      },
      label,
      placement,
    );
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

  const activeCourseMapEntry = useMemo(() => {
    void courseMapTick;
    if (!activeScorecardCourseId) return null;
    return courseMapCacheRef.current.get(activeScorecardCourseId) ?? null;
  }, [activeScorecardCourseId, courseMapTick]);

  const activeHoleOutlines = useMemo(() => {
    if (
      !activeCourseMapEntry ||
      activeCourseMapEntry.status !== "ready" ||
      selectedHoleNumber === null
    ) {
      return null;
    }
    const list = activeCourseMapEntry.data.outlines.filter((o) => o.hole === selectedHoleNumber);
    return list.length > 0 ? list : null;
  }, [activeCourseMapEntry, selectedHoleNumber]);

  const browseCourseMapEntry = useMemo(() => {
    void courseMapTick;
    if (!selectedCourseMapId) return null;
    return courseMapCacheRef.current.get(selectedCourseMapId) ?? null;
  }, [selectedCourseMapId, courseMapTick]);

  const browseCourseMap =
    browseCourseMapEntry?.status === "ready" ? browseCourseMapEntry.data : null;

  const browseActiveHole = useMemo(() => {
    if (!browseCourseMap) return null;
    return (
      browseCourseMap.holes.find((h) => h.hole === browseHoleNumber) ??
      browseCourseMap.holes[0] ??
      null
    );
  }, [browseCourseMap, browseHoleNumber]);

  const browseActiveHoleIndex = useMemo(() => {
    if (!browseCourseMap || !browseActiveHole) return -1;
    return browseCourseMap.holes.findIndex((h) => h.hole === browseActiveHole.hole);
  }, [browseCourseMap, browseActiveHole]);

  const browseActiveHoleOutlines = useMemo(() => {
    if (!browseCourseMap || !browseActiveHole) return null;
    const list = browseCourseMap.outlines.filter((o) => o.hole === browseActiveHole.hole);
    return list.length > 0 ? list : null;
  }, [browseCourseMap, browseActiveHole]);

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

  const renderBannerBox = (banner: ActionBanner) => (
    <div
      key={banner.id}
      role={banner.kind === "success" ? "status" : "alert"}
      data-action-banner="true"
      data-testid={`action-banner-${banner.kind}`}
      className={`rounded-xl px-3.5 py-2.5 text-sm font-semibold border ${
        banner.kind === "success"
          ? "bg-emerald-50 border-emerald-300 text-emerald-950"
          : banner.kind === "offline"
            ? "bg-amber-50 border-amber-400 text-amber-950"
            : "bg-red-50 border-red-300 text-red-900"
      }`}
    >
      {t(banner.text)}
    </div>
  );

  // 判斷某個就地提示是否已被移除清單而需改顯示於清單內原位置
  const holeShotPlacement =
    actionBanner?.placement.area === "hole_shot" ? actionBanner.placement : null;
  const holeShotBannerEventExists =
    holeShotPlacement !== null &&
    activeHoleEvents.some((ev) => ev.id === holeShotPlacement.eventId);
  const holeShotFallbackSlot =
    holeShotPlacement !== null && !holeShotBannerEventExists
      ? Math.min(holeShotPlacement.fallbackIndex, activeHoleEvents.length)
      : -1;

  const unaccountedPlacement =
    actionBanner?.placement.area === "unaccounted_item" ? actionBanner.placement : null;
  const unaccountedBannerEventExists =
    unaccountedPlacement !== null &&
    unaccounted.all.some((ev) => ev.id === unaccountedPlacement.eventId);
  const unaccountedFallbackSlot =
    unaccountedPlacement !== null && !unaccountedBannerEventExists
      ? Math.min(unaccountedPlacement.fallbackIndex, unaccounted.all.length)
      : -1;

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
                <h1 className="text-2xl font-bold tracking-tight">{t("成績")}</h1>
                {isDemoMode && (
                  <span
                    data-testid="demo-badge"
                    className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-amber-400 text-stone-950"
                  >
                    {t(DEMO_SCORECARD_BADGE)}
                  </span>
                )}
              </div>
            </div>

            <nav aria-label={t("主要導覽")} className="flex flex-wrap items-center justify-end gap-1.5">
              <LangToggle />
              <Link
                href="/"
                className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {t("刷標籤")}
              </Link>
              <Link
                href="/stats"
                className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {t("距離與分析")}
              </Link>
              <Link
                href="/map"
                className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {t("衛星地圖")}
              </Link>
              <Link
                href="/clubs"
                className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {t("我的球桿")}
              </Link>
              <Link
                href="/events"
                className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {t("事件")}
              </Link>
              {!isDemoMode && authState === "authenticated" && (
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-900 border border-emerald-700 text-emerald-100 text-xs font-semibold cursor-pointer"
                >
                  {t("登出")}
                </button>
              )}
            </nav>
          </div>

          {isDemoMode && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-400/15 border border-amber-400/50 px-3 py-2 text-xs text-amber-100">
              <span>
                <strong className="text-amber-300">{t(DEMO_SCORECARD_BADGE)}</strong>
                {t("：目前使用虛構球場與假資料，不呼叫伺服器、不寫入資料庫，重新整理即還原。")}
              </span>
              <Link
                href="/scorecard"
                className="inline-flex items-center min-h-[44px] px-2 underline underline-offset-2 font-bold text-amber-200 hover:text-white shrink-0"
              >
                {t("切換正式模式")}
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
            {t("目前沒有網路連線。成績需要連線讀取與儲存，請恢復網路後再操作。")}
          </div>
        )}

        {actionBanner && actionBanner.placement.area === "top" && renderBannerBox(actionBanner)}

        {authState === "loading" && (
          <div className="bg-white rounded-2xl p-5 border border-stone-200 text-base text-stone-700">
            {t("正在載入球局與成績…")}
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
                ? t("目前沒有網路連線")
                : pageError?.kind === "server"
                  ? t("伺服器暫時發生錯誤")
                  : t("無法載入成績資料")}
            </h2>
            <p className="text-sm text-stone-700">
              {t(pageError?.message ?? "無法連線至伺服器，請稍後再試。")}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void loadRoundsList()}
                className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer"
              >
                {t("重新嘗試")}
              </button>
              <Link
                href="/scorecard?demo=1"
                className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl bg-amber-100 text-amber-950 text-sm font-bold"
              >
                {t("開啟示範模式")}
              </Link>
            </div>
          </section>
        )}

        {authState === "unauthenticated" && !isDemoMode && (
          <section
            data-testid="login-panel"
            className="bg-white rounded-3xl p-5 shadow-sm border border-stone-200 max-w-md mx-auto space-y-4"
          >
            <h2 className="text-xl font-bold text-stone-950">{t("請先登入檢視成績")}</h2>
            {reauthNotice && (
              <div
                role="alert"
                className="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 text-sm text-amber-950 font-semibold"
              >
                {t(reauthNotice)}
              </div>
            )}
            <p className="text-sm text-stone-700">
              {t("正式成績受密碼保護；也可以先用示範模式體驗球局清單、成績卡、待確認建議與單洞檢視。")}
            </p>
            <form onSubmit={handleLogin} className="space-y-3">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("請輸入網頁登入密碼")}
                autoComplete="current-password"
                className="w-full min-h-[48px] px-4 rounded-xl border border-stone-300 text-base bg-stone-50"
              />
              {loginError && (
                <p role="alert" className="text-sm font-semibold text-red-700">
                  {t(loginError)}
                </p>
              )}
              <button
                type="submit"
                disabled={loginBusy}
                className="w-full min-h-[48px] rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-base font-bold cursor-pointer"
              >
                {t(loginBusy ? "登入中…" : "登入")}
              </button>
            </form>
            <Link
              href="/scorecard?demo=1"
              className="w-full inline-flex items-center justify-center min-h-[44px] rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-sm font-bold"
            >
              {t("先看示範資料（免登入）")}
            </Link>
          </section>
        )}

        {/* ==================== 視圖恢復卡：已登入但單場成績尚未載入或讀取失敗 ==================== */}
        {authState === "authenticated" &&
          activeView !== "list" &&
          activeView !== "course_maps" &&
          !scorecard && (
          <section
            role={loadingScorecard ? "status" : "alert"}
            data-testid={
              loadingScorecard ? "scorecard-loading-panel" : "scorecard-load-error-panel"
            }
            className="bg-white rounded-2xl p-5 shadow-sm border border-stone-200 space-y-4"
          >
            {loadingScorecard ? (
              <>
                <h2 className="text-lg font-bold text-stone-900">{t("正在載入這場球局的成績卡…")}</h2>
                <p className="text-sm text-stone-600">{t("請稍候，正在從伺服器讀取最新成績。")}</p>
                <button
                  type="button"
                  data-testid="scorecard-back-to-list-btn"
                  onClick={handleReturnToList}
                  className="min-h-[44px] px-4 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
                >
                  {t("球局清單")}
                </button>
              </>
            ) : (
              <>
                <h2 className="text-lg font-bold text-red-900">{t("無法載入這場球局的成績卡")}</h2>
                <p className="text-sm text-stone-700">
                  {t(scorecardLoadError?.message ?? "請檢查網路狀態或稍後再試。")}
                </p>
                <div className="flex flex-wrap gap-2.5">
                  {selectedRoundId && (
                    <button
                      type="button"
                      data-testid="scorecard-retry-btn"
                      onClick={() =>
                        void loadRoundScorecard(selectedRoundId, { keepView: true })
                      }
                      className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer"
                    >
                      {t("重新嘗試")}
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="scorecard-back-to-list-btn"
                    onClick={handleReturnToList}
                    className="flex-1 min-h-[44px] px-4 rounded-xl bg-white border border-stone-300 hover:bg-stone-100 text-stone-900 text-sm font-bold cursor-pointer"
                  >
                    {t("球局清單")}
                  </button>
                </div>
              </>
            )}
          </section>
        )}

        {/* ==================== 視圖 1：球局清單 ==================== */}
        {authState === "authenticated" && activeView === "list" && (
          <section aria-label={t("球局清單")} className="space-y-3" data-testid="rounds-list-view">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-stone-900">{t("球局清單")}</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="open-course-maps-btn"
                  onClick={handleOpenCourseMaps}
                  disabled={openingRoundId !== null}
                  className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-sm font-bold cursor-pointer"
                >
                  {t("看球場圖")}
                </button>
                <button
                  type="button"
                  onClick={() => void loadRoundsList()}
                  disabled={loadingScorecard || openingRoundId !== null}
                  className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-white border border-stone-300 disabled:opacity-50 text-stone-800 text-sm font-bold cursor-pointer"
                >
                  {t("重新整理")}
                </button>
              </div>
            </div>

            {openingRoundId !== null && (
              <div
                role="status"
                data-testid="round-opening-status"
                className="rounded-2xl bg-emerald-50 border border-emerald-300 px-4 py-3 text-sm font-bold text-emerald-950 flex items-center gap-2"
              >
                <span
                  aria-hidden="true"
                  className="inline-block w-3 h-3 rounded-full bg-emerald-600 animate-pulse"
                />
                <span>{t("正在載入球局成績卡，請稍候…")}</span>
              </div>
            )}

            {roundsData && roundsData.unknown_time_event_count > 0 && (
              <div className="rounded-2xl bg-stone-200/80 px-4 py-3 text-xs text-stone-800">
                {t("另有 {n} 筆沒有時間紀錄的感應，無法歸入球局。", { n: roundsData.unknown_time_event_count })}
              </div>
            )}

            {roundsData && roundsData.rounds.length === 0 ? (
              <div className="bg-white rounded-2xl p-6 border border-stone-200 text-center space-y-3">
                <p className="text-base font-bold text-stone-800">{t("目前還沒有球局紀錄")}</p>
                <p className="text-sm text-stone-600">
                  {t("先到刷標籤頁感應並上傳擊球紀錄，或開啟示範模式體驗成績卡。")}
                </p>
                <Link
                  href="/scorecard?demo=1"
                  className="inline-flex items-center justify-center min-h-[44px] px-5 rounded-xl bg-amber-100 text-amber-950 text-sm font-bold"
                >
                  {t("查看示範資料")}
                </Link>
              </div>
            ) : (
              <ul className="space-y-3">
                {(roundsData?.rounds ?? []).map((round) => {
                  const isTwoLoop = round.provisional_reasons.some(
                    (r) => r.code === "repeated_holes",
                  );
                  const isOpeningThis = openingRoundId === round.round_id;
                  const isDisabled = openingRoundId !== null;
                  return (
                    <li key={round.round_id}>
                      <button
                        type="button"
                        disabled={isDisabled}
                        aria-busy={isOpeningThis}
                        data-testid={`round-card-${round.round_id}`}
                        onClick={() =>
                          void loadRoundScorecard(round.round_id, { fromListClick: true })
                        }
                        className={`w-full text-left bg-white rounded-2xl p-4 border shadow-sm space-y-2.5 min-h-[44px] ${
                          isOpeningThis
                            ? "border-emerald-600 ring-2 ring-emerald-200 bg-emerald-50/40"
                            : isDisabled
                              ? "border-stone-200 opacity-60 cursor-not-allowed"
                              : "border-stone-200 hover:bg-emerald-50/40 active:bg-emerald-50 cursor-pointer"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <p className="text-xs font-semibold text-stone-500">
                              {t(formatDateRange(
                                round.started_at,
                                round.ended_at,
                                round.local_date,
                                round.spans_multiple_days,
                              ))}
                            </p>
                            <h3 className="text-base font-bold text-stone-950 break-words">
                              {round.course_name ?? t(round.course_message ?? "沒有這座球場的資料")}
                            </h3>
                          </div>

                          <div className="text-right shrink-0">
                            {isOpeningThis ? (
                              <span
                                data-testid="round-card-loading-badge"
                                className="inline-flex items-center px-2.5 py-1 rounded-full bg-emerald-700 text-white text-xs font-extrabold"
                              >
                                {t("載入中…")}
                              </span>
                            ) : (
                              <>
                                <p className="text-2xl font-extrabold text-emerald-900 leading-none">
                                  {formatScoreCell(round.total_strokes)}
                                  {round.total_strokes !== null && (
                                    <span className="text-xs font-semibold text-stone-600 ml-0.5">
                                      {t("桿")}
                                    </span>
                                  )}
                                </p>
                                <p className="text-xs font-bold text-stone-600 mt-1">
                                  {t("差 {v}", { v: formatToPar(round.to_par) })}
                                </p>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                          <span className="px-2.5 py-1 rounded-full bg-stone-100 text-stone-800">
                            {t("已記 {n} 洞", { n: round.holes_played })}
                          </span>
                          <span className="px-2.5 py-1 rounded-full bg-stone-100 text-stone-800">
                            {t("推桿 {v}", { v: formatScoreCell(round.total_putts) })}
                          </span>
                          <span className="px-2.5 py-1 rounded-full bg-stone-100 text-stone-800">
                            {t("罰桿 {v}", { v: formatScoreCell(round.total_penalties) })}
                          </span>
                          {round.pending_count > 0 && (
                            <span className="px-2.5 py-1 rounded-full bg-amber-400 text-stone-950 font-bold">
                              {t("待確認 {n} 筆", { n: round.pending_count })}
                            </span>
                          )}
                          {round.is_provisional && (
                            <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-950 border border-amber-300 font-bold">
                              {t("暫定")}
                            </span>
                          )}
                          {isTwoLoop && (
                            <span className="px-2.5 py-1 rounded-full bg-orange-100 text-orange-950 border border-orange-300 font-bold">
                              {t("這是兩圈加總")}
                            </span>
                          )}
                        </div>

                        {round.is_provisional && round.provisional_reasons.length > 0 && (
                          <p className="text-xs text-amber-900 bg-amber-50 rounded-xl px-3 py-2 border border-amber-200">
                            {t("暫定原因：{list}", { list: round.provisional_reasons.map((r) => t(r.label)).join("；") })}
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
          <section aria-label={t("單場成績卡")} className="space-y-4" data-testid="scorecard-detail-view">
            {/* 頂部返回列 */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleReturnToList}
                className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
              >
                {t("← 球局清單")}
              </button>
              <button
                type="button"
                disabled={loadingScorecard}
                onClick={() => void loadRoundScorecard(scorecard.round_id, { keepView: true })}
                className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-white border border-stone-300 text-stone-800 text-sm font-bold cursor-pointer"
              >
                {t(loadingScorecard ? "更新中…" : "重新整理")}
              </button>
            </div>

            {/* 球局標題摘要卡 */}
            <div className="bg-white rounded-2xl p-4 border border-stone-200 shadow-sm space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-stone-500">
                    {t(formatDateRange(
                      scorecard.started_at,
                      scorecard.ended_at,
                      scorecard.local_date,
                      scorecard.spans_multiple_days,
                    ))}
                  </p>
                  <h2 className="text-lg font-bold text-stone-950 break-words mt-0.5">
                    {scorecard.course?.name ?? t(scorecard.course_message ?? "沒有這座球場的資料")}
                  </h2>
                </div>
                {scorecard.is_provisional && (
                  <span
                    data-testid="provisional-badge"
                    className="shrink-0 px-3 py-1 rounded-full bg-amber-100 border border-amber-400 text-amber-950 text-xs font-extrabold"
                  >
                    {t("暫定")}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-4 gap-2 pt-1 text-center">
                <div className="rounded-xl bg-emerald-50 p-2">
                  <p className="text-[11px] text-emerald-900 font-semibold">{t("總桿")}</p>
                  <p className="text-xl font-extrabold text-emerald-950">
                    {formatScoreCell(scorecard.summary.total.strokes)}
                  </p>
                </div>
                <div className="rounded-xl bg-stone-100 p-2">
                  <p className="text-[11px] text-stone-600 font-semibold">{t("標準桿差")}</p>
                  <p className="text-xl font-extrabold text-stone-950">
                    {formatToPar(scorecard.summary.total.to_par)}
                  </p>
                </div>
                <div className="rounded-xl bg-stone-100 p-2">
                  <p className="text-[11px] text-stone-600 font-semibold">{t("推桿#total")}</p>
                  <p className="text-xl font-extrabold text-stone-950">
                    {formatScoreCell(scorecard.summary.total.putts)}
                  </p>
                </div>
                <div className="rounded-xl bg-stone-100 p-2">
                  <p className="text-[11px] text-stone-600 font-semibold">{t("罰桿#total")}</p>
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
                <p className="text-base font-extrabold">{t("這是兩圈加總")}</p>
                <p className="text-sm">
                  {t("這場球局有球洞重複打到多圈（例如 9 洞球場連打兩圈），目前成績卡顯示的是兩圈加總桿數，本系統不會自動拆成兩張成績卡。")}
                </p>
              </div>
            )}

            {/* ① 「待確認」放最上面，一次處理一筆 */}
            {firstPending && firstPendingPrompt ? (
              <section
                aria-label={t("待確認建議")}
                data-testid="pending-suggestion-card"
                className="rounded-2xl bg-amber-50 border-2 border-amber-400 p-4 shadow-sm space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-1 rounded-full bg-amber-400 text-stone-950 text-xs font-extrabold">
                    {t("待確認（第 1 筆，共 {n} 筆）", { n: scorecard.pending_suggestions.length })}
                  </span>
                  {firstPending.hole_number && (
                    <span className="text-xs font-bold text-amber-950">
                      {t("第 {n} 洞", { n: firstPending.hole_number })}
                    </span>
                  )}
                </div>

                <h3 className="text-base font-extrabold text-stone-950">
                  {t(firstPendingPrompt.title)}
                </h3>
                <p className="text-sm text-stone-800">{t(firstPendingPrompt.detail)}</p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={actionBusy}
                    data-testid="suggestion-accept-btn"
                    onClick={() =>
                      handleResolveSuggestion(firstPending, "accept", {
                        area: "pending_suggestion",
                      })
                    }
                    className="w-full min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-sm font-bold cursor-pointer"
                  >
                    {t(firstPendingPrompt.acceptLabel)}
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    data-testid="suggestion-reject-btn"
                    onClick={() =>
                      handleResolveSuggestion(firstPending, "reject", {
                        area: "pending_suggestion",
                      })
                    }
                    className="w-full min-h-[44px] px-4 rounded-xl bg-white border border-stone-400 hover:bg-stone-100 disabled:opacity-60 text-stone-900 text-sm font-bold cursor-pointer"
                  >
                    {t(firstPendingPrompt.rejectLabel)}
                  </button>
                </div>

                {actionBanner &&
                  actionBanner.placement.area === "pending_suggestion" &&
                  renderBannerBox(actionBanner)}
              </section>
            ) : (
              actionBanner &&
              actionBanner.placement.area === "pending_suggestion" &&
              renderBannerBox(actionBanner)
            )}

            {/* 已處理建議（可查看與還原） */}
            {scorecard.resolved_suggestions.length > 0 ? (
              <section className="bg-white rounded-2xl border border-stone-200 overflow-hidden">
                <button
                  type="button"
                  data-testid="toggle-resolved-btn"
                  onClick={() => setShowResolvedSuggestions((v) => !v)}
                  className="w-full min-h-[44px] px-4 py-3 flex items-center justify-between text-sm font-bold text-stone-800 cursor-pointer"
                >
                  <span>
                    {t("已處理建議（{n} 筆，可查看與還原）", { n: scorecard.resolved_suggestions.length })}
                  </span>
                  <span>{t(showResolvedSuggestions ? "收起 ▲" : "展開 ▼")}</span>
                </button>
                {actionBanner && actionBanner.placement.area === "resolved_suggestion" && (
                  <div className="px-3.5 pb-3">{renderBannerBox(actionBanner)}</div>
                )}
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
                              {t(item.status === "accepted" ? "已隱藏前一筆／暫定球" : "已保留兩筆")}
                            </span>
                            {item.hole_number && (
                              <span className="text-xs font-semibold text-stone-500">
                                {t("第 {n} 洞", { n: item.hole_number })}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-stone-700">{t(prompt.detail)}</p>
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              handleResolveSuggestion(item, "reset", {
                                area: "resolved_suggestion",
                              })
                            }
                            className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 text-stone-900 text-xs font-bold cursor-pointer"
                          >
                            {t("還原為待確認")}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            ) : (
              actionBanner &&
              actionBanner.placement.area === "resolved_suggestion" &&
              renderBannerBox(actionBanner)
            )}

            {/* ② 暫定原因白話列表 */}
            {scorecard.is_provisional && scorecard.provisional_reasons.length > 0 && (
              <section
                aria-label={t("暫定原因")}
                data-testid="provisional-reasons-card"
                className="rounded-2xl bg-amber-50/70 border border-amber-300 p-4 space-y-2"
              >
                <h3 className="text-sm font-extrabold text-amber-950">{t("為什麼標示「暫定」？")}</h3>
                <ul className="list-disc pl-5 space-y-1.5 text-sm text-amber-950">
                  {scorecard.provisional_reasons.map((reason) => (
                    <li key={reason.code}>
                      {t(describeProvisionalReason(reason, scorecard.course?.hole_count ?? null))}
                    </li>
                  ))}
                </ul>
                {scorecard.unbound_tags.length > 0 && (
                  <Link
                    href="/clubs"
                    className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl bg-amber-200 hover:bg-amber-300 text-amber-950 text-xs font-bold"
                  >
                    {t("前往「我的球桿」綁定未綁定貼紙 →")}
                  </Link>
                )}
              </section>
            )}

            {/* ③ 「有幾筆未計入」入口，可點進去改洞號 */}
            <section
              aria-label={t("未計入紀錄入口")}
              data-testid="unaccounted-entry-card"
              className="bg-white rounded-2xl border border-stone-200 p-4 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="space-y-0.5 min-w-0">
                <p className="text-sm font-extrabold text-stone-950">
                  {t("有 {n} 筆未計入", { n: unaccounted.all.length })}
                </p>
                <p className="text-xs text-stone-600">
                  {t("不確定 {a} 筆 · 洞外 {b} 筆 · 未綁定 {c} 筆", { a: unaccounted.uncertain.length, b: unaccounted.offCourse.length, c: unaccounted.unbound.length })}
                  {hiddenEvents.length > 0 ? ` · ${t("已隱藏 {n} 筆", { n: hiddenEvents.length })}` : ""}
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
                {t("查看並改洞號 →")}
              </button>
            </section>

            {/* ④ 成績卡主表（前九、後九、總計；點擊任一洞進入單洞檢視） */}
            <section
              aria-label={t("逐洞成績表")}
              className="bg-white rounded-2xl border border-stone-200 shadow-sm overflow-hidden"
            >
              <div className="px-4 py-2.5 bg-stone-50 border-b border-stone-200 flex items-center justify-between">
                <h3 className="text-sm font-bold text-stone-900">
                  {t("成績卡（點擊任一洞查看地圖與加減桿）")}
                </h3>
              </div>

              <table className="w-full table-fixed text-center border-collapse text-sm">
                <thead>
                  <tr className="bg-emerald-950 text-emerald-100 text-xs">
                    <th className="py-2.5 w-[18%]">{t("洞")}</th>
                    <th className="py-2.5 w-[15%]">Par</th>
                    <th className="py-2.5 w-[18%]">{t("桿數")}</th>
                    <th className="py-2.5 w-[15%]">{t("推桿#total")}</th>
                    <th className="py-2.5 w-[15%]">{t("罰桿#column")}</th>
                    <th className="py-2.5 w-[19%]">{t("標準桿差")}</th>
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
                      <td className="py-2.5">{t("前九")}</td>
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
                      <td className="py-2.5">{t("後九")}</td>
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
                    <td className="py-3">{t("總計")}</td>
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
          <section aria-label={t("單洞地圖與每一桿")} className="space-y-4" data-testid="hole-detail-view">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setActiveView("scorecard");
                  setActionBanner(null);
                }}
                className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
              >
                {t("← 成績卡")}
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
                  {t("上一洞")}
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
                  {t("下一洞")}
                </button>
              </div>
            </div>

            {/* 單洞桿數與手動加減桿卡 */}
            <div className="bg-white rounded-2xl p-4 border border-stone-200 shadow-sm space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2
                    data-testid="hole-detail-heading"
                    className="text-xl font-extrabold text-stone-950"
                  >
                    {t("第 {n} 洞", { n: activeHole.hole_number })}
                  </h2>
                  <p className="text-xs text-stone-600">
                    {t("標準桿 {par} · 球桿 {clubs} · 推桿 {putts} · 罰桿 {penalties}", {
                      par: formatScoreCell(activeHole.par),
                      clubs: activeHole.club_strokes,
                      putts: formatScoreCell(activeHole.putts),
                      penalties: activeHole.penalty_strokes,
                    })}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-2xl font-extrabold text-emerald-900">
                    {formatScoreCell(activeHole.strokes)}
                    {activeHole.strokes !== null && (
                      <span className="text-xs font-semibold text-stone-600 ml-0.5">{t("桿")}</span>
                    )}
                  </p>
                  <p className="text-xs font-bold text-stone-600">
                    {t("差 {v}", { v: formatToPar(activeHole.to_par) })}
                  </p>
                </div>
              </div>

              <div className="pt-2 border-t border-stone-200 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-semibold text-stone-700">
                  {t("手動調整：")}
                  <strong className="ml-1 text-stone-950">
                    {activeHole.manual_delta === 0
                      ? t("無")
                      : activeHole.manual_delta > 0
                        ? t("{n} 桿", { n: `+${activeHole.manual_delta}` })
                        : t("{n} 桿", { n: activeHole.manual_delta })}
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
                      {t("還原桿數")}
                    </button>
                  )}
                </div>
              </div>

              {actionBanner &&
                actionBanner.placement.area === "hole_strokes" &&
                renderBannerBox(actionBanner)}
            </div>

            {/* 單洞地圖 */}
            <HoleMapPanel
              hole={activeHole}
              holeEvents={activeHoleEvents}
              holeOutlines={activeHoleOutlines}
              outlineStatus={activeCourseMapEntry?.status ?? "idle"}
              selectedEventId={selectedEventId}
              onSelectEvent={setSelectedEventId}
              courseAttribution={scorecard.course?.attribution ?? null}
            />

            {/* 該洞每一桿明細 */}
            <section className="space-y-2.5">
              <h3 className="text-base font-bold text-stone-900">
                {t("本洞每一桿（{n} 筆，點標題可於圖上標出）", { n: activeHoleEvents.length })}
              </h3>
              {activeHoleEvents.length === 0 ? (
                <div className="space-y-2.5">
                  {actionBanner &&
                    actionBanner.placement.area === "hole_shot" &&
                    renderBannerBox(actionBanner)}
                  <div className="bg-white rounded-2xl p-4 border border-stone-200 text-sm text-stone-600">
                    {t("這一洞目前沒有感應紀錄（顯示為「—」）。如果是整洞漏刷，可使用上方「+1」手動補記桿數。")}
                  </div>
                </div>
              ) : (
                <ul className="space-y-2.5">
                  {activeHoleEvents.map((ev, idx) => {
                    const isSelected = selectedEventId === ev.id;
                    const hasPlottableCoord =
                      ev.has_location &&
                      typeof ev.current_lat === "number" &&
                      typeof ev.current_lon === "number";
                    const showInlineBanner =
                      actionBanner?.placement.area === "hole_shot" &&
                      actionBanner.placement.eventId === ev.id;
                    return (
                      <Fragment key={ev.id}>
                        {holeShotFallbackSlot === idx && actionBanner && (
                          <li>{renderBannerBox(actionBanner)}</li>
                        )}
                        <li
                          data-testid={`shot-item-${ev.id}`}
                          data-selected={isSelected ? "true" : "false"}
                          className={`bg-white rounded-2xl p-3.5 border space-y-2.5 ${
                            isSelected
                              ? "border-amber-500 ring-2 ring-amber-200 bg-amber-50/30"
                              : "border-stone-200"
                          }`}
                        >
                          <button
                            type="button"
                            data-testid={`shot-select-btn-${ev.id}`}
                            onClick={() => setSelectedEventId(ev.id)}
                            className="w-full min-h-[44px] text-left flex items-start justify-between gap-2 cursor-pointer"
                          >
                            <div className="min-w-0">
                              <p className="text-sm font-extrabold text-stone-950">
                                #{idx + 1} · {t(getShotDisplayName(ev))}
                              </p>
                              <p className="text-xs text-stone-500 mt-0.5">
                                {formatLocalTime(ev.utc_time)} ·{" "}
                                {ev.is_hole_overridden
                                  ? t("已手動指定洞號")
                                  : ev.inferred_without_location
                                    ? t("無定位依前後推估")
                                    : t("自動分洞")}
                                {!ev.counts_as_stroke && ` · ${t("目前不計桿")}`}
                              </p>
                              {!hasPlottableCoord && (
                                <p
                                  data-testid={`shot-no-location-notice-${ev.id}`}
                                  className="inline-block mt-1 px-2 py-0.5 rounded-full bg-stone-200 text-stone-700 text-xs font-bold"
                                >
                                  {t("沒有定位，圖上無法標出")}
                                </p>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                              {isSelected && hasPlottableCoord && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-400 text-stone-950 text-xs font-extrabold">
                                  {t("圖上已標出")}
                                </span>
                              )}
                              {ev.tag_kind === "penalty" && (
                                <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-900 text-xs font-bold">
                                  {t("罰桿 +{n}", { n: penaltyStrokes(ev.tag_uid) })}
                                </span>
                              )}
                              {ev.tag_kind === null && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 text-xs font-bold">
                                  {t("未綁定")}
                                </span>
                              )}
                            </div>
                          </button>

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                              <span>{t("改洞號")}</span>
                              <select
                                aria-label={t("變更第 {n} 筆的洞號", { n: idx + 1 })}
                                disabled={actionBusy}
                                value={ev.effective_hole ?? ""}
                                onChange={(e) => {
                                  const val = Number.parseInt(e.target.value, 10);
                                  if (Number.isInteger(val) && val >= 1 && val <= 18) {
                                    handleHoleOverride(
                                      ev.id,
                                      { action: "set", hole_number: val },
                                      { area: "hole_shot", eventId: ev.id, fallbackIndex: idx },
                                    );
                                  }
                                }}
                                className="min-h-[44px] px-2.5 rounded-xl border border-stone-300 bg-stone-50 text-sm font-bold text-stone-900"
                              >
                                {ALL_HOLE_OPTIONS.map((num) => (
                                  <option key={num} value={num}>
                                    {t("第 {n} 洞", { n: num })}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <button
                              type="button"
                              disabled={actionBusy}
                              data-testid={`shot-exclude-btn-${ev.id}`}
                              onClick={() =>
                                handleHoleOverride(
                                  ev.id,
                                  { action: "set", hole_number: 0 },
                                  { area: "hole_shot", eventId: ev.id, fallbackIndex: idx },
                                )
                              }
                              className="min-h-[44px] px-3 rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 text-stone-900 text-xs font-bold cursor-pointer"
                            >
                              {t("設為不計")}
                            </button>

                            {ev.is_hole_overridden && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() =>
                                  handleHoleOverride(
                                    ev.id,
                                    { action: "reset" },
                                    { area: "hole_shot", eventId: ev.id, fallbackIndex: idx },
                                  )
                                }
                                className="min-h-[44px] px-3 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-xs font-bold cursor-pointer"
                              >
                                {t("還原洞號")}
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() =>
                                handleToggleEventVisibility(ev, "hide", {
                                  area: "hole_shot",
                                  eventId: ev.id,
                                  fallbackIndex: idx,
                                })
                              }
                              className="min-h-[44px] px-3 rounded-xl bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-semibold cursor-pointer"
                            >
                              {t("隱藏此筆")}
                            </button>
                          </div>

                          {showInlineBanner && actionBanner && renderBannerBox(actionBanner)}
                        </li>
                      </Fragment>
                    );
                  })}
                  {holeShotFallbackSlot === activeHoleEvents.length && actionBanner && (
                    <li>{renderBannerBox(actionBanner)}</li>
                  )}
                </ul>
              )}
            </section>
          </section>
        )}

        {/* ==================== 視圖 3b：未計入與已隱藏紀錄 ==================== */}
        {authState === "authenticated" && activeView === "unaccounted" && scorecard && (
          <section
            aria-label={t("未計入紀錄")}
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
                {t("← 成績卡")}
              </button>
              <span className="text-sm font-bold text-stone-700">
                {t("未計入 {n} 筆", { n: unaccounted.all.length })}
              </span>
            </div>

            {unaccounted.all.length === 0 ? (
              <div className="space-y-2.5">
                {actionBanner &&
                  actionBanner.placement.area === "unaccounted_item" &&
                  renderBannerBox(actionBanner)}
                <div className="bg-white rounded-2xl p-5 border border-stone-200 text-sm text-stone-700">
                  {t("目前沒有未計入的感應紀錄。")}
                </div>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {unaccounted.all.map((ev, idx) => {
                  const statusLabel =
                    ev.effective_hole === null
                      ? "不確定洞號"
                      : ev.effective_hole === 0
                        ? "洞外／設為不計"
                        : "未綁定貼紙（不計桿）";
                  const showInlineBanner =
                    actionBanner?.placement.area === "unaccounted_item" &&
                    actionBanner.placement.eventId === ev.id;
                  return (
                    <Fragment key={ev.id}>
                      {unaccountedFallbackSlot === idx && actionBanner && (
                        <li>{renderBannerBox(actionBanner)}</li>
                      )}
                      <li
                        data-testid={`unaccounted-item-${ev.id}`}
                        className="bg-white rounded-2xl p-4 border border-stone-200 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-extrabold text-stone-950">
                              {t(getShotDisplayName(ev))}
                            </p>
                            <p className="text-xs text-stone-500 mt-0.5">
                              {formatLocalTime(ev.utc_time)} · {t(statusLabel)}
                            </p>
                          </div>
                          <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-950 text-xs font-bold shrink-0">
                            {t(statusLabel)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                            <span>{t("指定洞號")}</span>
                            <select
                              aria-label={t("為 {name} 指定洞號", { name: t(getShotDisplayName(ev)) })}
                              disabled={actionBusy}
                              value={
                                ev.effective_hole !== null && ev.effective_hole >= 1
                                  ? String(ev.effective_hole)
                                  : ""
                              }
                              onChange={(e) => {
                                const val = Number.parseInt(e.target.value, 10);
                                if (Number.isInteger(val) && val >= 1 && val <= 18) {
                                  handleHoleOverride(
                                    ev.id,
                                    { action: "set", hole_number: val },
                                    {
                                      area: "unaccounted_item",
                                      eventId: ev.id,
                                      fallbackIndex: idx,
                                    },
                                  );
                                }
                              }}
                              className="min-h-[44px] px-2.5 rounded-xl border border-stone-300 bg-stone-50 text-sm font-bold text-stone-900"
                            >
                              <option value="">{t("請選擇洞號…")}</option>
                              {ALL_HOLE_OPTIONS.map((num) => (
                                <option key={num} value={num}>
                                  {t("第 {n} 洞", { n: num })}
                                </option>
                              ))}
                            </select>
                          </label>

                          {ev.effective_hole !== 0 && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() =>
                                handleHoleOverride(
                                  ev.id,
                                  { action: "set", hole_number: 0 },
                                  {
                                    area: "unaccounted_item",
                                    eventId: ev.id,
                                    fallbackIndex: idx,
                                  },
                                )
                              }
                              className="min-h-[44px] px-3 rounded-xl bg-stone-100 hover:bg-stone-200 border border-stone-300 text-stone-900 text-xs font-bold cursor-pointer"
                            >
                              {t("設為不計")}
                            </button>
                          )}

                          {ev.is_hole_overridden && (
                            <button
                              type="button"
                              disabled={actionBusy}
                              onClick={() =>
                                handleHoleOverride(
                                  ev.id,
                                  { action: "reset" },
                                  {
                                    area: "unaccounted_item",
                                    eventId: ev.id,
                                    fallbackIndex: idx,
                                  },
                                )
                              }
                              className="min-h-[44px] px-3 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-950 text-xs font-bold cursor-pointer"
                            >
                              {t("還原自動分洞")}
                            </button>
                          )}

                          {ev.tag_kind === null && (
                            <Link
                              href={`/clubs?tag=${encodeURIComponent(ev.tag_uid)}`}
                              className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-emerald-700 text-white text-xs font-bold"
                            >
                              {t("前往綁定球桿")}
                            </Link>
                          )}
                        </div>

                        {showInlineBanner && actionBanner && renderBannerBox(actionBanner)}
                      </li>
                    </Fragment>
                  );
                })}
                {unaccountedFallbackSlot === unaccounted.all.length && actionBanner && (
                  <li>{renderBannerBox(actionBanner)}</li>
                )}
              </ul>
            )}

            {/* 已隱藏紀錄（可還原顯示） */}
            {hiddenEvents.length > 0 ? (
              <div className="bg-white rounded-2xl border border-stone-200 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowHiddenEvents((v) => !v)}
                  className="w-full min-h-[44px] px-4 py-3 flex items-center justify-between text-sm font-bold text-stone-800 cursor-pointer"
                >
                  <span>{t("已隱藏感應（{n} 筆，可還原顯示）", { n: hiddenEvents.length })}</span>
                  <span>{t(showHiddenEvents ? "收起 ▲" : "展開 ▼")}</span>
                </button>
                {actionBanner && actionBanner.placement.area === "hidden_item" && (
                  <div className="px-3.5 pb-3">{renderBannerBox(actionBanner)}</div>
                )}
                {showHiddenEvents && (
                  <ul className="divide-y divide-stone-200 border-t border-stone-200">
                    {hiddenEvents.map((ev) => (
                      <li
                        key={ev.id}
                        className="p-3.5 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <p className="text-sm font-bold text-stone-800">
                            {t(getShotDisplayName(ev))}
                          </p>
                          <p className="text-xs text-stone-500">
                            {formatLocalTime(ev.utc_time)}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() =>
                            handleToggleEventVisibility(ev, "show", {
                              area: "hidden_item",
                              eventId: ev.id,
                            })
                          }
                          className="min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer"
                        >
                          {t("還原顯示")}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              actionBanner &&
              actionBanner.placement.area === "hidden_item" &&
              renderBannerBox(actionBanner)
            )}
          </section>
        )}

        {/* ==================== 視圖 4：看球場圖（無球局也能瀏覽） ==================== */}
        {authState === "authenticated" && activeView === "course_maps" && (
          <section aria-label={t("球場圖瀏覽")} className="space-y-4" data-testid="course-maps-view">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="course-maps-back-btn"
                onClick={handleReturnToList}
                className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
              >
                {t("← 球局清單")}
              </button>

              {browseCourseMap && browseActiveHole && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="course-maps-prev-hole-btn"
                    disabled={browseActiveHoleIndex <= 0}
                    onClick={() => {
                      if (browseActiveHoleIndex > 0) {
                        setBrowseHoleNumber(browseCourseMap.holes[browseActiveHoleIndex - 1].hole);
                      }
                    }}
                    className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-white border border-stone-300 disabled:opacity-40 text-stone-900 text-xs font-bold cursor-pointer"
                  >
                    {t("上一洞")}
                  </button>
                  <button
                    type="button"
                    data-testid="course-maps-next-hole-btn"
                    disabled={
                      browseActiveHoleIndex < 0 ||
                      browseActiveHoleIndex >= browseCourseMap.holes.length - 1
                    }
                    onClick={() => {
                      if (
                        browseActiveHoleIndex >= 0 &&
                        browseActiveHoleIndex < browseCourseMap.holes.length - 1
                      ) {
                        setBrowseHoleNumber(browseCourseMap.holes[browseActiveHoleIndex + 1].hole);
                      }
                    }}
                    className="inline-flex items-center justify-center min-h-[44px] px-3 rounded-xl bg-white border border-stone-300 disabled:opacity-40 text-stone-900 text-xs font-bold cursor-pointer"
                  >
                    {t("下一洞")}
                  </button>
                </div>
              )}
            </div>

            {courseMapsListLoading && (
              <div
                role="status"
                className="bg-white rounded-2xl p-5 border border-stone-200 text-sm text-stone-700 font-semibold"
              >
                {t("正在載入可瀏覽的球場清單…")}
              </div>
            )}

            {!courseMapsListLoading && courseMapsListError && (
              <div
                role="alert"
                data-testid="course-maps-list-error"
                className="bg-white rounded-2xl p-5 border border-red-200 space-y-3"
              >
                <h2 className="text-base font-bold text-red-900">{t("無法讀取球場圖清單")}</h2>
                <p className="text-sm text-stone-700">{t(courseMapsListError.message)}</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void loadCourseMapsList()}
                    className="flex-1 min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer"
                  >
                    {t("重新嘗試")}
                  </button>
                  <button
                    type="button"
                    onClick={handleReturnToList}
                    className="flex-1 min-h-[44px] px-4 rounded-xl bg-white border border-stone-300 text-stone-900 text-sm font-bold cursor-pointer"
                  >
                    {t("球局清單")}
                  </button>
                </div>
              </div>
            )}

            {!courseMapsListLoading && !courseMapsListError && courseMapsList && courseMapsList.length === 0 && (
              <div
                data-testid="course-maps-empty"
                className="bg-white rounded-2xl p-6 border border-stone-200 text-center space-y-2"
              >
                <p className="text-base font-bold text-stone-900">{t("目前沒有可瀏覽的球場圖")}</p>
                <p className="text-sm text-stone-600">
                  {t("匯入含球道圖外框的球場資料後，就可以在這裡直接翻看每一洞的球道圖。")}
                </p>
              </div>
            )}

            {!courseMapsListLoading &&
              !courseMapsListError &&
              courseMapsList &&
              courseMapsList.length > 0 && (
                <div className="space-y-3">
                  {/* 球場選擇器 */}
                  <div className="bg-white rounded-2xl p-3.5 border border-stone-200 space-y-2">
                    <p className="text-xs font-bold text-stone-600">
                      {t("選擇球場（僅列出有球道圖的球場）")}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {courseMapsList.map((course) => {
                        const isPicked = course.course_id === selectedCourseMapId;
                        return (
                          <button
                            key={course.course_id}
                            type="button"
                            data-testid={`course-map-option-${course.course_id}`}
                            aria-pressed={isPicked}
                            onClick={() => handleSelectCourseMap(course.course_id)}
                            className={`min-h-[44px] px-3.5 rounded-xl text-sm font-bold border cursor-pointer ${
                              isPicked
                                ? "bg-emerald-700 border-emerald-800 text-white"
                                : "bg-stone-50 border-stone-300 text-stone-900 hover:bg-stone-100"
                            }`}
                          >
                            {course.name.includes(`${course.hole_count} 洞`)
                              ? course.name
                              : t("{name}（{n} 洞）", { name: course.name, n: course.hole_count })}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {browseCourseMapEntry?.status === "loading" && (
                    <div
                      role="status"
                      className="bg-white rounded-2xl p-5 border border-stone-200 text-sm text-stone-700 font-semibold"
                    >
                      {t("正在載入球道圖…")}
                    </div>
                  )}

                  {browseCourseMapEntry?.status === "error" && selectedCourseMapId && (
                    <div
                      role="alert"
                      data-testid="course-map-detail-error"
                      className="bg-white rounded-2xl p-5 border border-red-200 space-y-3"
                    >
                      <h2 className="text-base font-bold text-red-900">{t("無法讀取球道圖")}</h2>
                      <p className="text-sm text-stone-700">{t(browseCourseMapEntry.message)}</p>
                      <button
                        type="button"
                        onClick={() =>
                          void ensureCourseMapLoaded(selectedCourseMapId, { forceRetry: true })
                        }
                        className="min-h-[44px] px-4 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold cursor-pointer"
                      >
                        {t("重新嘗試")}
                      </button>
                    </div>
                  )}

                  {browseCourseMap && browseActiveHole && (
                    <>
                      <div className="bg-white rounded-2xl p-4 border border-stone-200 shadow-sm flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-xs font-semibold text-stone-500">
                            {browseCourseMap.name}
                          </p>
                          <h2
                            data-testid="course-map-hole-heading"
                            className="text-xl font-extrabold text-stone-950"
                          >
                            {t("第 {n} 洞 · 標準桿 {par}", { n: browseActiveHole.hole, par: browseActiveHole.par })}
                          </h2>
                        </div>
                        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-700">
                          <span>{t("跳至球洞")}</span>
                          <select
                            aria-label={t("選擇要瀏覽的洞號")}
                            data-testid="course-map-hole-select"
                            value={browseActiveHole.hole}
                            onChange={(e) => {
                              const val = Number.parseInt(e.target.value, 10);
                              if (Number.isInteger(val)) {
                                setBrowseHoleNumber(val);
                              }
                            }}
                            className="min-h-[44px] px-2.5 rounded-xl border border-stone-300 bg-stone-50 text-sm font-bold text-stone-900"
                          >
                            {browseCourseMap.holes.map((h) => (
                              <option key={h.hole} value={h.hole}>
                                {t("第 {n} 洞（Par {par}）", { n: h.hole, par: h.par })}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      <HoleMapPanel
                        hole={{
                          hole_number: browseActiveHole.hole,
                          par: browseActiveHole.par,
                          route: browseActiveHole.route,
                          greens: browseActiveHole.greens,
                        }}
                        holeEvents={[]}
                        holeOutlines={browseActiveHoleOutlines}
                        outlineStatus="ready"
                        courseAttribution={browseCourseMap.attribution}
                        browseOnly
                      />
                    </>
                  )}
                </div>
              )}
          </section>
        )}

        <footer
          data-testid="osm-attribution-footer"
          className="pt-2 pb-6 text-center text-xs text-stone-500 space-y-1"
        >
          <p>
            {t("球場路線與圖資來源：")}{t(OSM_ATTRIBUTION)}
            {!(browseCourseMap ?? scorecard?.course)?.attribution.includes("ODbL") &&
              ` · ${t(PHOTO2_ATTRIBUTION)}`}
          </p>
        </footer>
      </div>
    </main>
  );
}
