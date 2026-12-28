"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FocusRequest, TileLoadState } from "./MapCanvas";
import {
  fetchMapDayDetail,
  fetchMapDays,
  MAP_ADJUST_TIMEOUT_MS,
  MAP_FETCH_TIMEOUT_MS,
  postEventAdjustment,
} from "../lib/map-client.mjs";
import {
  createMapAdjustmentManager,
  type MapAdjustmentManager,
} from "../lib/map-controller.mjs";
import {
  buildDaySummary,
  createDemoMapStore,
  DEMO_COURSE_LABEL,
  type MapAdjustmentPayload,
} from "../lib/map-demo-data.mjs";
import {
  computeAdjacentSegments,
  computeMapSegments,
  findNearbyVisibleEvents,
  formatLocalTime,
  getMapEventLabel,
  getVisiblePlottableEvents,
  type MapDayDetail,
  type MapDaySummary,
  type MapEventItem,
  type PreviewCoordsMap,
} from "../lib/map-geometry.mjs";
import { formatDistance, getUnit, type DistanceUnit } from "../lib/units.mjs";
import {
  DEFAULT_TILE_SOURCE_ID,
  getAlternateTileSource,
  getEnabledMapTileSources,
  getMapTileSource,
} from "../lib/map-tiles.mjs";
import { fetchWithTimeout, LOGIN_TIMEOUT_MS } from "../lib/uploader.mjs";
import LangToggle from "./LangToggle";
import { useLang } from "./useLang";

function MapLoading() {
  const { t } = useLang();
  return (
    <div className="w-full h-full flex items-center justify-center bg-emerald-950/90 text-emerald-100 text-sm font-semibold px-4 text-center">
      {t("正在載入衛星地圖引擎…")}
    </div>
  );
}

// 僅在 /map 客戶端載入 MapLibre GL JS，絕不拖慢首頁刷標籤頁
const MapCanvas = dynamic(() => import("./MapCanvas"), {
  ssr: false,
  loading: () => <MapLoading />,
});

type PageAuthState = "loading" | "authenticated" | "unauthenticated" | "error";

interface SaveErrorBanner {
  eventId: number;
  message: string;
  retryPayload: MapAdjustmentPayload | null;
}

interface PendingReauthAdjustment {
  date: string;
  eventId: number;
  eventLabel: string;
  payload: MapAdjustmentPayload;
  actionDescription: string;
}

function describeAdjustmentAction(payload: MapAdjustmentPayload): string {
  if (payload.action === "move") return "移動點位";
  if (payload.action === "reset") return "還原位置";
  if (payload.action === "hide") return "隱藏此點";
  if (payload.action === "show") return "還原顯示";
  return "點位調整";
}

function formatCoord(lat: number | null, lon: number | null): string {
  if (typeof lat !== "number" || typeof lon !== "number") {
    return "無定位";
  }
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
}

export default function MapWorkspace() {
  const { t } = useLang();
  const searchParams = useSearchParams();
  const isDemoMode = searchParams.get("demo") === "1";

  const [authState, setAuthState] = useState<PageAuthState>(
    isDemoMode ? "authenticated" : "loading",
  );
  const [pageError, setPageError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [days, setDays] = useState<MapDaySummary[]>([]);
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [dayDetail, setDayDetail] = useState<MapDayDetail | null>(null);
  const [loadingDay, setLoadingDay] = useState(false);

  const [tileSourceId, setTileSourceId] = useState<string>(DEFAULT_TILE_SOURCE_ID);
  const [tileReloadNonce, setTileReloadNonce] = useState<number>(0);
  const [tileLoadState, setTileLoadState] = useState<TileLoadState>("loading");
  const [isOffline, setIsOffline] = useState<boolean>(false);
  // 首次繪製固定用碼（與伺服器一致），掛載後才讀使用者的選擇
  const [unit, setUnitState] = useState<DistanceUnit>("yd");
  useEffect(() => setUnitState(getUnit()), []);

  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [previewCoordsById, setPreviewCoordsById] = useState<PreviewCoordsMap>({});
  const [draggingEventId, setDraggingEventId] = useState<number | null>(null);
  const [savingEventId, setSavingEventId] = useState<number | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<SaveErrorBanner | null>(null);
  const [pendingReauth, setPendingReauth] = useState<PendingReauthAdjustment | null>(
    null,
  );

  const demoStoreRef = useRef<ReturnType<typeof createDemoMapStore> | null>(null);
  const activeFetchRef = useRef<AbortController | null>(null);
  const fetchSeqRef = useRef(0);
  const dayDetailRef = useRef<MapDayDetail | null>(null);
  dayDetailRef.current = dayDetail;
  const selectedDateRef = useRef<string>("");
  selectedDateRef.current = selectedDate;
  const pendingReauthRef = useRef<PendingReauthAdjustment | null>(null);
  pendingReauthRef.current = pendingReauth;
  const tileLoadStateRef = useRef<TileLoadState>("loading");
  tileLoadStateRef.current = tileLoadState;
  const wasOfflineRef = useRef<boolean>(false);

  const adjustmentManagerRef = useRef<MapAdjustmentManager | null>(null);

  const enabledTileSources = useMemo(() => getEnabledMapTileSources(), []);
  const tileSource = useMemo(() => getMapTileSource(tileSourceId), [tileSourceId]);
  const alternateTileSource = useMemo(
    () => getAlternateTileSource(tileSourceId),
    [tileSourceId],
  );

  // 監測瀏覽器離線狀態；恢復網路時僅於曾經離線或圖磚異常時原地重載圖磚（不重建地圖）
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const initiallyOffline = !navigator.onLine;
    setIsOffline(initiallyOffline);
    wasOfflineRef.current = initiallyOffline;

    const onOffline = () => {
      wasOfflineRef.current = true;
      setIsOffline(true);
    };
    const onOnline = () => {
      const shouldReloadTiles =
        wasOfflineRef.current ||
        tileLoadStateRef.current === "error" ||
        tileLoadStateRef.current === "slow";
      wasOfflineRef.current = false;
      setIsOffline(false);
      if (shouldReloadTiles) {
        setTileLoadState("loading");
        setTileReloadNonce((n) => n + 1);
      }
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  // 初始化調整管理器（示範模式不注入任何 API 寫入函式）
  useEffect(() => {
    const manager = createMapAdjustmentManager({
      isDemoMode,
      postAdjustment: isDemoMode
        ? undefined
        : ({ eventId, payload, controller }) =>
            postEventAdjustment({
              eventId,
              payload,
              fetchImpl: fetch,
              timeoutMs: MAP_ADJUST_TIMEOUT_MS,
              controller,
            }),
    });
    adjustmentManagerRef.current = manager;
    return () => {
      manager.abortAll();
    };
  }, [isDemoMode]);

  const applyDayDetailState = useCallback(
    (
      detail: MapDayDetail,
      options?: {
        preferredEventId?: number | null;
        preserveSaveError?: SaveErrorBanner | null;
      },
    ) => {
      setDayDetail(detail);
      setSelectedDate(detail.date);
      setPreviewCoordsById({});
      setDraggingEventId(null);
      setSaveError(options?.preserveSaveError ?? null);
      setSaveNotice(null);
      adjustmentManagerRef.current?.seedConfirmedEvents([
        ...detail.events,
        ...detail.unknown_time_events,
      ]);
      const visible = getVisiblePlottableEvents(detail.events);
      setSelectedEventId((prev) => {
        const preferred = options?.preferredEventId ?? null;
        if (
          preferred !== null &&
          detail.events.some((e) => e.id === preferred && !e.is_hidden && e.has_location)
        ) {
          return preferred;
        }
        if (
          prev !== null &&
          detail.events.some((e) => e.id === prev && !e.is_hidden && e.has_location)
        ) {
          return prev;
        }
        return visible[0]?.id ?? null;
      });
    },
    [],
  );

  // 載入單日詳細資料（正式模式才呼叫 /api/）
  const loadDayDetail = useCallback(
    async (
      date: string,
      options?: {
        preferredEventId?: number | null;
        preserveSaveError?: SaveErrorBanner | null;
      },
    ) => {
      if (!date) {
        return;
      }
      if (isDemoMode) {
        const store = demoStoreRef.current;
        if (!store) {
          return;
        }
        const found = store.detailsByDate[date];
        if (found) {
          applyDayDetailState(
            {
              ...found,
              events: found.events.map((e) => ({ ...e })),
              unknown_time_events: found.unknown_time_events.map((e) => ({ ...e })),
              segments: computeMapSegments(found.events),
            },
            options,
          );
        }
        return;
      }

      const reqId = ++fetchSeqRef.current;
      activeFetchRef.current?.abort();
      const controller = new AbortController();
      activeFetchRef.current = controller;

      setLoadingDay(true);
      setPageError(null);
      try {
        const res = await fetchMapDayDetail({
          date,
          fetchImpl: fetch,
          timeoutMs: MAP_FETCH_TIMEOUT_MS,
          controller,
        });
        if (fetchSeqRef.current !== reqId || res.kind === "aborted") {
          return;
        }
        if (res.kind === "unauthenticated") {
          setAuthState("unauthenticated");
          setDayDetail(null);
          return;
        }
        if (res.kind !== "ok") {
          setPageError(res.message);
          return;
        }
        applyDayDetailState(res.detail, options);
      } finally {
        if (fetchSeqRef.current === reqId) {
          setLoadingDay(false);
        }
      }
    },
    [applyDayDetailState, isDemoMode],
  );

  // 載入日期清單（示範模式直接讀取記憶體假資料，零 /api/ 呼叫；重新登入後保留原檢視日期與未儲存提示）
  const loadDaysList = useCallback(
    async (options?: {
      preferredDate?: string | null;
      restoreReauth?: PendingReauthAdjustment | null;
    }) => {
      if (isDemoMode) {
        const store = createDemoMapStore();
        demoStoreRef.current = store;
        setAuthState("authenticated");
        setPageError(null);
        setDays(store.days);
        const targetDate =
          (options?.preferredDate &&
            store.detailsByDate[options.preferredDate] &&
            options.preferredDate) ||
          store.days[0]?.date ||
          "";
        if (targetDate && store.detailsByDate[targetDate]) {
          applyDayDetailState({
            ...store.detailsByDate[targetDate],
            events: store.detailsByDate[targetDate].events.map((e) => ({ ...e })),
            unknown_time_events: store.detailsByDate[targetDate].unknown_time_events.map(
              (e) => ({ ...e }),
            ),
            segments: computeMapSegments(store.detailsByDate[targetDate].events),
          });
        }
        return;
      }

      const reqId = ++fetchSeqRef.current;
      activeFetchRef.current?.abort();
      const controller = new AbortController();
      activeFetchRef.current = controller;

      setPageError(null);
      setAuthState((prev) => (prev === "authenticated" ? "authenticated" : "loading"));

      const res = await fetchMapDays({
        fetchImpl: fetch,
        timeoutMs: MAP_FETCH_TIMEOUT_MS,
        controller,
      });
      if (fetchSeqRef.current !== reqId || res.kind === "aborted") {
        return;
      }
      if (res.kind === "unauthenticated") {
        setDays([]);
        setDayDetail(null);
        setAuthState("unauthenticated");
        return;
      }
      if (res.kind !== "ok") {
        setPageError(res.message);
        setAuthState((prev) => (prev === "authenticated" ? "authenticated" : "error"));
        return;
      }

      setAuthState("authenticated");
      setDays(res.days);

      const preferred = options?.preferredDate ?? null;
      const hasPreferred =
        preferred !== null && res.days.some((d) => d.date === preferred);
      const targetDate = hasPreferred ? preferred : res.days[0]?.date ?? "";

      const reauth = options?.restoreReauth ?? null;
      const restoredError: SaveErrorBanner | null = reauth
        ? {
            eventId: reauth.eventId,
            message: `重新登入完成，剛才對「${reauth.eventLabel}」的${reauth.actionDescription}尚未儲存。點「重試」可直接補存，或重新操作。`,
            retryPayload: reauth.payload,
          }
        : null;

      if (targetDate) {
        await loadDayDetail(targetDate, {
          preferredEventId: reauth?.eventId ?? null,
          preserveSaveError: restoredError,
        });
      } else {
        setSelectedDate("");
        setDayDetail(null);
        setSaveError(restoredError);
      }
    },
    [applyDayDetailState, isDemoMode, loadDayDetail],
  );

  useEffect(() => {
    void loadDaysList();
    return () => {
      fetchSeqRef.current += 1;
      activeFetchRef.current?.abort();
    };
  }, [loadDaysList]);

  // 輔助更新單筆事件並同步重建連線與日摘要
  const replaceEventInState = useCallback(
    (updatedEvent: MapEventItem) => {
      setDayDetail((prev) => {
        if (!prev) {
          return prev;
        }
        const nextEvents = prev.events.map((ev) =>
          ev.id === updatedEvent.id ? updatedEvent : ev,
        );
        const nextUnknown = prev.unknown_time_events.map((ev) =>
          ev.id === updatedEvent.id ? updatedEvent : ev,
        );
        const nextDetail: MapDayDetail = {
          ...prev,
          events: nextEvents,
          unknown_time_events: nextUnknown,
          segments: computeMapSegments(nextEvents),
        };
        if (isDemoMode && demoStoreRef.current) {
          demoStoreRef.current.detailsByDate[prev.date] = nextDetail;
        }
        const nextSummary = buildDaySummary(prev.date, nextEvents, nextUnknown);
        setDays((prevDays) =>
          prevDays.map((d) => (d.date === prev.date ? nextSummary : d)),
        );
        return nextDetail;
      });
    },
    [isDemoMode],
  );

  // 送出任何點位調整（拖曳儲存、還原位置、隱藏此點、還原顯示）
  const runAdjustment = useCallback(
    async (eventId: number, payload: MapAdjustmentPayload, successText: string) => {
      const detail = dayDetailRef.current;
      const manager = adjustmentManagerRef.current;
      if (!detail || !manager) {
        return;
      }
      const target =
        detail.events.find((e) => e.id === eventId) ??
        detail.unknown_time_events.find((e) => e.id === eventId);
      if (!target) {
        return;
      }

      setSavingEventId(eventId);
      setSaveError(null);
      setSaveNotice(null);

      const outcome = await manager.submit({
        event: target,
        payload,
        onOptimistic: (optimistic) => {
          replaceEventInState(optimistic);
        },
      });

      if (outcome.kind === "superseded") {
        return;
      }

      setSavingEventId((curr) => (curr === eventId ? null : curr));

      if (outcome.kind === "ok") {
        setPendingReauth(null);
        replaceEventInState(outcome.event);
        setSaveNotice(
          isDemoMode ? `${successText}（示範資料僅存於記憶體）` : successText,
        );
        if (payload.action === "hide" && selectedEventId === eventId) {
          const remaining = getVisiblePlottableEvents(
            dayDetailRef.current?.events ?? [],
          ).filter((e) => e.id !== eventId);
          setSelectedEventId(remaining[0]?.id ?? null);
        }
        if (payload.action === "show" && outcome.event.has_location && outcome.event.utc_time) {
          setSelectedEventId(eventId);
          setFocusRequest({ eventId, nonce: Date.now() });
        }
        return;
      }

      // 儲存失敗或登入過期：立即回滾至上次成功狀態
      replaceEventInState(outcome.rolledBackEvent);
      if (outcome.kind === "unauthenticated") {
        const nextPending: PendingReauthAdjustment = {
          date: detail.date,
          eventId,
          eventLabel: getMapEventLabel(target),
          payload,
          actionDescription: describeAdjustmentAction(payload),
        };
        pendingReauthRef.current = nextPending;
        setPendingReauth(nextPending);
        setAuthState("unauthenticated");
        return;
      }
      setSaveError({
        eventId,
        message: outcome.message,
        retryPayload: outcome.retryRequest?.payload ?? null,
      });
    },
    [isDemoMode, replaceEventInState, selectedEventId],
  );

  const handleDragPreview = useCallback((eventId: number, lat: number, lon: number) => {
    setDraggingEventId(eventId);
    setPreviewCoordsById({ [eventId]: { lat, lon } });
  }, []);

  const handleDragCommit = useCallback(
    (eventId: number, lat: number, lon: number) => {
      setDraggingEventId(null);
      setPreviewCoordsById({});
      void runAdjustment(eventId, { action: "move", lat, lon }, "已儲存新的點位位置");
    },
    [runAdjustment],
  );

  const handleDragCancel = useCallback((eventId: number) => {
    setDraggingEventId((curr) => (curr === eventId ? null : curr));
    setPreviewCoordsById({});
  }, []);

  const handleLogin = async (formEvent: React.FormEvent<HTMLFormElement>) => {
    formEvent.preventDefault();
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
      if (response.status === 401) {
        setLoginError("密碼不正確，請重新輸入。");
        return;
      }
      if (response.status === 429) {
        setLoginError("登入失敗次數過多，請稍後 5 分鐘再試。");
        return;
      }
      if (!response.ok) {
        setLoginError("登入失敗，請稍後再試。");
        return;
      }
      setPassword("");
      const savedPending = pendingReauthRef.current;
      const targetDate = savedPending?.date ?? selectedDateRef.current ?? null;
      pendingReauthRef.current = null;
      setPendingReauth(null);
      await loadDaysList({
        preferredDate: targetDate,
        restoreReauth: savedPending,
      });
    } catch {
      setLoginError("無法連線至伺服器，請確認網路後再試。");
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
    pendingReauthRef.current = null;
    setPendingReauth(null);
    setDays([]);
    setDayDetail(null);
    setSelectedDate("");
    setAuthState("unauthenticated");
  };

  const events = dayDetail?.events ?? [];
  const unknownTimeEvents = dayDetail?.unknown_time_events ?? [];
  const visibleEvents = useMemo(
    () => getVisiblePlottableEvents(events, previewCoordsById),
    [events, previewCoordsById],
  );
  const hiddenEvents = useMemo(
    () => events.filter((e) => e.is_hidden),
    [events],
  );
  const noLocationEvents = useMemo(
    () => events.filter((e) => !e.has_location && !e.is_hidden),
    [events],
  );

  // 拖曳中與儲存後皆呼叫同一個 computeMapSegments 函式
  const liveSegments = useMemo(
    () => computeMapSegments(events, previewCoordsById),
    [events, previewCoordsById],
  );
  const segmentAfterByEventId = useMemo(() => {
    const map = new Map<number, number>();
    for (const seg of liveSegments) {
      map.set(seg.from_event_id, seg.distance_yards);
    }
    return map;
  }, [liveSegments]);

  const totalYards = useMemo(
    () => liveSegments.reduce((acc, seg) => acc + seg.distance_yards, 0),
    [liveSegments],
  );

  const activeFocusEventId = draggingEventId ?? selectedEventId;
  const selectedEvent = useMemo(
    () =>
      activeFocusEventId !== null
        ? events.find((e) => e.id === activeFocusEventId) ?? null
        : null,
    [activeFocusEventId, events],
  );

  const selectedAdjacent = useMemo(() => {
    if (activeFocusEventId === null) {
      return { prevSegment: null, nextSegment: null };
    }
    return computeAdjacentSegments(events, activeFocusEventId, previewCoordsById);
  }, [activeFocusEventId, events, previewCoordsById]);

  const nearbyVisibleEvents = useMemo(() => {
    if (selectedEventId === null) {
      return [];
    }
    return findNearbyVisibleEvents(events, selectedEventId, 15, previewCoordsById);
  }, [events, selectedEventId, previewCoordsById]);

  const currentDayIndex = days.findIndex((d) => d.date === selectedDate);
  const showTileWarning =
    isOffline || tileLoadState === "error" || tileLoadState === "slow";

  const handleSelectFromList = (eventId: number) => {
    setSelectedEventId(eventId);
    setFocusRequest({ eventId, nonce: Date.now() });
  };

  return (
    <main className="min-h-screen bg-stone-100 text-stone-950 overflow-x-hidden">
      <header className="bg-emerald-950 text-white px-4 pt-4 pb-3.5 shadow-md">
        <div className="max-w-3xl mx-auto space-y-2.5">
          {/* 放不下時整排按鈕換到標題下一行 */}
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-semibold tracking-wider text-emerald-300">
                  Golf Tracker
                </p>
                {isDemoMode && (
                  <span
                    data-testid="demo-badge"
                    className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-amber-400 text-stone-950 text-xs font-extrabold tracking-wide"
                  >
                    {t("示範資料")}
                  </span>
                )}
              </div>
              <h1 className="text-2xl font-bold tracking-tight mt-0.5">{t("衛星地圖")}</h1>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <LangToggle />
              <Link
                href="/"
                className="px-2.5 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {t("刷標籤")}
              </Link>
              <Link
                href="/scorecard"
                className="px-2.5 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {t("成績")}
              </Link>
              <Link
                href="/clubs"
                className="px-2.5 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {t("我的球桿")}
              </Link>
              <Link
                href="/events"
                className="px-2.5 py-1.5 rounded-lg bg-emerald-800 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                {t("事件清單")}
              </Link>
              {!isDemoMode && authState === "authenticated" && (
                <button
                  type="button"
                  onClick={handleLogout}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-900 border border-emerald-700 text-emerald-100 text-xs font-semibold cursor-pointer"
                >
                  {t("登出")}
                </button>
              )}
            </div>
          </div>

          {isDemoMode && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-400/15 border border-amber-400/50 px-3 py-2 text-xs text-amber-100">
              <span>
                <strong className="text-amber-300">{t("示範資料")}</strong>{t("：{course}。拖曳與隱藏僅存於記憶體，重新整理後恢復，不呼叫伺服器。", { course: t(DEMO_COURSE_LABEL) })}
              </span>
              <Link
                href="/map"
                className="underline underline-offset-2 font-bold text-amber-200 hover:text-white shrink-0"
              >
                {t("切換正式模式")}
              </Link>
            </div>
          )}
        </div>
      </header>

      <div className="max-w-3xl mx-auto px-3 py-4 space-y-3.5">
        {authState === "loading" && (
          <div className="bg-white rounded-2xl p-5 border border-stone-200 text-base text-stone-700">
            {t("正在載入衛星地圖資料…")}
          </div>
        )}

        {authState === "error" && (
          <section
            role="alert"
            className="bg-white rounded-2xl p-5 shadow-sm border border-red-200 space-y-3"
          >
            <h2 className="text-xl font-bold text-red-900">{t("無法載入地圖資料")}</h2>
            <p className="text-sm text-stone-700">
              {t(pageError ?? "無法連線至伺服器，請檢查網路狀態後重試。")}
            </p>
            <button
              type="button"
              onClick={() => void loadDaysList()}
              className="w-full min-h-[44px] rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-base font-bold cursor-pointer"
            >
              {t("重新嘗試")}
            </button>
          </section>
        )}

        {authState === "unauthenticated" && !isDemoMode && (
          <section className="bg-white rounded-3xl p-5 shadow-sm border border-stone-200 max-w-md mx-auto space-y-4">
            <h2 className="text-xl font-bold text-stone-950">{t("請先登入檢視衛星地圖")}</h2>
            {pendingReauth && (
              <div
                role="alert"
                data-testid="reauth-unsaved-notice"
                className="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2.5 text-xs text-amber-950 space-y-1"
              >
                <p className="font-bold">{t("登入已過期，剛才的調整尚未儲存")}</p>
                <p>
                  {t("您對「{label}」的{action}未能儲存。重新登入後會自動回到 {date}，並提供「重試」按鈕補存。", { label: t(pendingReauth.eventLabel), action: t(pendingReauth.actionDescription), date: pendingReauth.date })}
                </p>
              </div>
            )}
            <p className="text-sm text-stone-700">
              {t("正式軌跡資料受密碼保護；若想先體驗拖曳、重算距離與隱藏功能，可直接開啟示範模式。")}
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
                className="w-full min-h-[48px] rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:bg-emerald-600/70 text-white text-base font-bold cursor-pointer"
              >
                {loginBusy ? t("登入中…") : t("登入")}
              </button>
            </form>
            <div className="pt-2 border-t border-stone-200 text-center">
              <Link
                href="/map?demo=1"
                className="inline-block text-sm font-bold text-emerald-800 underline underline-offset-4 hover:text-emerald-950"
              >
                {t("免登入體驗示範模式（/map?demo=1） →")}
              </Link>
            </div>
          </section>
        )}

        {authState === "authenticated" && (
          <>
            {/* 日期與圖資來源列（上方區域高度固定，儲存或錯誤提示改置於地圖下方避免地圖跳動） */}
            <section
              aria-label={t("日期與空照圖來源")}
              className="bg-white rounded-2xl p-3.5 shadow-sm border border-stone-200 space-y-3"
            >
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="map-date-select"
                  className="text-xs font-bold text-stone-600 shrink-0"
                >
                  {t("日期")}
                </label>
                <select
                  id="map-date-select"
                  value={selectedDate}
                  onChange={(e) => void loadDayDetail(e.target.value)}
                  disabled={days.length === 0 || loadingDay}
                  className="flex-1 min-w-[150px] min-h-[40px] px-3 rounded-xl border border-stone-300 bg-stone-50 text-sm font-bold text-stone-900"
                >
                  {days.length === 0 ? (
                    <option value="">{t("尚無任何日期紀錄")}</option>
                  ) : (
                    days.map((d) => (
                      <option key={d.date} value={d.date}>
                        {t("{date}（{p} 點 / 共 {n} 筆）", { date: d.date, p: d.plottable_events, n: d.total_events })}
                      </option>
                    ))
                  )}
                </select>
                {days.length > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={currentDayIndex < 0 || currentDayIndex >= days.length - 1 || loadingDay}
                      onClick={() => {
                        const prevDay = days[currentDayIndex + 1];
                        if (prevDay) void loadDayDetail(prevDay.date);
                      }}
                      className="min-h-[40px] px-2.5 rounded-xl border border-stone-300 bg-stone-50 text-xs font-bold text-stone-800 disabled:opacity-40 cursor-pointer"
                    >
                      {t("前一天")}
                    </button>
                    <button
                      type="button"
                      disabled={currentDayIndex <= 0 || loadingDay}
                      onClick={() => {
                        const nextDay = days[currentDayIndex - 1];
                        if (nextDay) void loadDayDetail(nextDay.date);
                      }}
                      className="min-h-[40px] px-2.5 rounded-xl border border-stone-300 bg-stone-50 text-xs font-bold text-stone-800 disabled:opacity-40 cursor-pointer"
                    >
                      {t("後一天")}
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-stone-100">
                <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-stone-700">
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-900 border border-emerald-200">
                    {t("地圖顯示 {n} 點", { n: visibleEvents.length })}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-950 border border-amber-200">
                    {t("連線總計 {distance}", { distance: t(formatDistance(totalYards, unit)) })}
                  </span>
                  {hiddenEvents.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-stone-100 text-stone-700">
                      {t("已隱藏 {n}", { n: hiddenEvents.length })}</span>
                  )}
                  {noLocationEvents.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-stone-100 text-stone-700">
                      {t("無定位 {n}", { n: noLocationEvents.length })}</span>
                  )}
                  {unknownTimeEvents.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-stone-100 text-stone-700">
                      {t("時間不明 {n}", { n: unknownTimeEvents.length })}</span>
                  )}
                </div>

                {enabledTileSources.length > 1 ? (
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-stone-500">{t("空照圖")}</span>
                    <div
                      role="group"
                      aria-label={t("空照圖來源切換")}
                      className="inline-flex rounded-lg border border-stone-300 overflow-hidden"
                    >
                      {enabledTileSources.map((src) => {
                        const active = src.id === tileSource.id;
                        return (
                          <button
                            key={src.id}
                            type="button"
                            onClick={() => {
                              setTileSourceId(src.id);
                              setTileLoadState("loading");
                            }}
                            className={`px-2.5 py-1 text-xs font-bold cursor-pointer ${
                              active
                                ? "bg-emerald-800 text-white"
                                : "bg-white text-stone-700 hover:bg-stone-50"
                            }`}
                          >
                            {t(src.shortName)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <span className="text-xs font-semibold text-stone-500">
                    {t("空照圖：{name}", { name: t(tileSource.shortName) })}</span>
                )}
              </div>
            </section>

            {/* 衛星地圖容器（所有動態提示均置於地圖下方，確保地圖位置 0 px 不跳動） */}
            <section
              aria-label={t("衛星地圖檢視")}
              className="relative w-full h-[54vh] min-h-[330px] max-h-[520px] rounded-2xl overflow-hidden border border-stone-300 shadow-sm bg-emerald-950"
            >
              <MapCanvas
                distanceUnit={unit}
                tileSource={tileSource}
                tileReloadNonce={tileReloadNonce}
                dayKey={selectedDate}
                visibleEvents={visibleEvents}
                selectedEventId={selectedEventId}
                previewCoordsById={previewCoordsById}
                focusRequest={focusRequest}
                onSelectEvent={(id) => setSelectedEventId(id)}
                onDragPreview={handleDragPreview}
                onDragCommit={handleDragCommit}
                onDragCancel={handleDragCancel}
                onTileLoadState={(st) => setTileLoadState(st)}
              />

              {/* 左上角持續示範標籤與拖曳中即時距離提示 */}
              <div className="pointer-events-none absolute top-2.5 left-2.5 right-12 flex flex-col items-start gap-1.5 z-20">
                {isDemoMode && (
                  <span className="px-2.5 py-1 rounded-full bg-amber-400/95 text-stone-950 text-xs font-extrabold shadow">
                    {t("示範資料 · 單指拖點微調位置")}
                  </span>
                )}
                {draggingEventId !== null && selectedEvent && (
                  <div
                    data-testid="live-drag-readout"
                    className="px-3 py-1.5 rounded-xl bg-emerald-950/92 border border-amber-300 text-white text-xs font-bold shadow-lg"
                  >
                    {t("拖曳「{label}」：", { label: t(getMapEventLabel(selectedEvent)) })}
                    {selectedAdjacent.prevSegment
                      ? t(" 上一段 {distance}", { distance: t(formatDistance(selectedAdjacent.prevSegment.distance_yards, unit)) })
                      : t(" 起點")}
                    {selectedAdjacent.nextSegment
                      ? t(" · 下一段 {distance}", { distance: t(formatDistance(selectedAdjacent.nextSegment.distance_yards, unit)) })
                      : t(" · 終點")}
                  </div>
                )}
              </div>

              {/* 固定顯示圖資來源（依國土測繪中心使用條款必備） */}
              <div
                data-testid="tile-attribution"
                className="absolute bottom-0 inset-x-0 bg-stone-950/80 text-stone-100 text-[11px] leading-snug px-2.5 py-1.5 z-20 flex flex-wrap items-center justify-between gap-1"
              >
                <span>{t(tileSource.attribution)}</span>
                <span className="text-stone-300">{t("最高層級 Z{z}", { z: tileSource.maxZoom })}</span>
              </div>
            </section>

            {/* 狀態與錯誤提示區（固定於地圖下方，出現或消失皆不影響地圖位置） */}
            {showTileWarning && (
              <div
                role="alert"
                data-testid="tile-error-banner"
                className="rounded-2xl bg-amber-50 border border-amber-300 px-3.5 py-3 text-xs text-amber-950 space-y-2"
              >
                <p className="font-bold">
                  {isOffline
                    ? t("目前裝置離線，空照圖暫時無法載入。點位連線、下方清單與距離仍可檢視。")
                    : tileLoadState === "slow"
                      ? t("空照圖（{name}）載入較慢或暫無回應。點位連線、下方清單與距離仍可正常檢視與操作。", { name: t(tileSource.shortName) })
                      : t("空照圖（{name}）讀取失敗或連線不穩。點位連線、下方清單與距離仍可檢視。", { name: t(tileSource.shortName) })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setTileLoadState("loading");
                      setTileReloadNonce((n) => n + 1);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold cursor-pointer"
                  >
                    {t("重新載入圖資")}
                  </button>
                  {alternateTileSource && alternateTileSource.id !== tileSource.id && (
                    <button
                      type="button"
                      onClick={() => {
                        setTileSourceId(alternateTileSource.id);
                        setTileLoadState("loading");
                      }}
                      className="px-3 py-1.5 rounded-lg bg-white border border-amber-400 text-amber-950 font-bold cursor-pointer"
                    >
                      {t("改用 {name}", { name: t(alternateTileSource.shortName) })}
                    </button>
                  )}
                </div>
              </div>
            )}

            {saveError && (
              <div
                role="alert"
                data-testid="save-error-banner"
                className="rounded-2xl bg-red-50 border border-red-300 px-3.5 py-3 text-xs text-red-950 flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <p className="font-bold">{t("調整未能儲存，點位已回到上次成功位置")}</p>
                  <p className="mt-0.5 text-red-800">{t(saveError.message)}</p>
                </div>
                {saveError.retryPayload && (
                  <button
                    type="button"
                    onClick={() =>
                      void runAdjustment(
                        saveError.eventId,
                        saveError.retryPayload!,
                        "已重試並儲存調整",
                      )
                    }
                    className="min-h-[36px] px-3.5 rounded-xl bg-red-700 text-white font-bold cursor-pointer shrink-0"
                  >
                    {t("重試")}
                  </button>
                )}
              </div>
            )}

            {saveNotice && !saveError && (
              <div
                role="status"
                data-testid="save-notice-banner"
                className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs font-semibold text-emerald-900"
              >
                {t(saveNotice)}
              </div>
            )}

            {pageError && (
              <div
                role="alert"
                className="rounded-2xl bg-red-50 border border-red-200 px-3.5 py-3 text-xs text-red-900 flex items-center justify-between gap-2"
              >
                <span>{t(pageError)}</span>
                {selectedDate && (
                  <button
                    type="button"
                    onClick={() => void loadDayDetail(selectedDate)}
                    className="px-3 py-1.5 rounded-lg bg-red-700 text-white font-bold cursor-pointer"
                  >
                    {t("重試")}
                  </button>
                )}
              </div>
            )}

            {/* 已選取點位操作卡（含近距離重疊點快速切換、還原位置、隱藏此點） */}
            {selectedEvent && (
              <section
                aria-label={t("已選取點位操作")}
                data-testid="selected-point-card"
                className="bg-white rounded-2xl p-4 shadow-sm border border-emerald-200 space-y-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {selectedEvent.tag_kind === "penalty" ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 border border-amber-400 text-red-800 text-xs font-extrabold">
                          {t("▲ 罰桿貼紙")}
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-950 text-xs font-extrabold">
                          {t("第 {n} 點", { n: visibleEvents.findIndex((e) => e.id === selectedEvent.id) + 1 })}
                        </span>
                      )}
                      <h2 className="text-lg font-extrabold text-stone-950">
                        {t(getMapEventLabel(selectedEvent))}
                      </h2>
                      {selectedEvent.is_moved && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 text-xs font-bold">
                          {t("已微調位置")}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-stone-600 mt-1">
                      {t("時間：{time} · 標籤", { time: t(formatLocalTime(selectedEvent.utc_time)) })}{" "}
                      <span className="font-mono">{selectedEvent.tag_uid}</span>
                    </p>
                  </div>
                  {savingEventId === selectedEvent.id && (
                    <span className="text-xs font-bold text-emerald-700 shrink-0">
                      {t("儲存中…")}
                    </span>
                  )}
                </div>

                {/* 前後距離即時顯示 */}
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-xl bg-stone-50 border border-stone-200 px-3 py-2">
                    <p className="text-stone-500 font-semibold">{t("與上一點距離")}</p>
                    <p className="text-base font-extrabold text-stone-950 mt-0.5">
                      {selectedAdjacent.prevSegment
                        ? t(formatDistance(selectedAdjacent.prevSegment.distance_yards, unit))
                        : t("—（起點）")}
                    </p>
                  </div>
                  <div className="rounded-xl bg-stone-50 border border-stone-200 px-3 py-2">
                    <p className="text-stone-500 font-semibold">{t("與下一點距離")}</p>
                    <p className="text-base font-extrabold text-stone-950 mt-0.5">
                      {selectedAdjacent.nextSegment
                        ? t(formatDistance(selectedAdjacent.nextSegment.distance_yards, unit))
                        : t("—（終點）")}
                    </p>
                  </div>
                </div>

                <div className="text-[11px] text-stone-600 space-y-0.5 font-mono">
                  <p>
                    {t("目前座標：{v}", { v: t(formatCoord(selectedEvent.current_lat, selectedEvent.current_lon)) })}
                  </p>
                  {selectedEvent.is_moved && (
                    <p className="text-stone-500">
                      {t("原始座標：{v}", { v: t(formatCoord(selectedEvent.original_lat, selectedEvent.original_lon)) })}
                    </p>
                  )}
                </div>

                {/* 近距離重疊點（如連續推桿、換桿重複點）一鍵切換 */}
                {nearbyVisibleEvents.length > 1 && (
                  <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-2.5 space-y-1.5">
                    <p className="text-xs font-bold text-emerald-950">
                      {t("附近有多個相近點位（點選直接切換）：")}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {nearbyVisibleEvents.map((nearEv) => {
                        const nearIdx = visibleEvents.findIndex((e) => e.id === nearEv.id);
                        const isCurrent = nearEv.id === selectedEvent.id;
                        return (
                          <button
                            key={nearEv.id}
                            type="button"
                            onClick={() => handleSelectFromList(nearEv.id)}
                            className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                              isCurrent
                                ? "bg-emerald-800 text-white"
                                : "bg-white border border-emerald-300 text-emerald-950"
                            }`}
                          >
                            #{nearIdx + 1} {t(getMapEventLabel(nearEv))}（
                            {t(formatLocalTime(nearEv.utc_time))}）
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      setFocusRequest({ eventId: selectedEvent.id, nonce: Date.now() })
                    }
                    className="min-h-[42px] px-3.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer"
                  >
                    {t("定位到此點")}
                  </button>
                  {selectedEvent.is_moved && (
                    <button
                      type="button"
                      disabled={savingEventId === selectedEvent.id}
                      onClick={() =>
                        void runAdjustment(
                          selectedEvent.id,
                          { action: "reset" },
                          "已還原至原始座標",
                        )
                      }
                      className="min-h-[42px] px-3.5 rounded-xl bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-950 text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      {t("還原位置")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={savingEventId === selectedEvent.id}
                    onClick={() =>
                      void runAdjustment(
                        selectedEvent.id,
                        { action: "hide" },
                        "已隱藏此點並重新連線重算距離",
                      )
                    }
                    className="min-h-[42px] px-3.5 rounded-xl bg-stone-200 hover:bg-stone-300 text-stone-900 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    {t("隱藏此點")}
                  </button>
                </div>
                <p className="text-[11px] text-stone-500">
                  {t("提示：直接按住地圖上的點單指拖曳即可微調位置，放開自動儲存；所有調整皆可隨時還原。")}
                </p>
              </section>
            )}

            {/* 1. 地圖路線點位與距離清單 */}
            <section
              aria-label={t("當日路線點位清單")}
              className="bg-white rounded-2xl p-4 shadow-sm border border-stone-200 space-y-2.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-extrabold text-stone-950">
                  {t("路線點位與距離（{n} 點）", { n: visibleEvents.length })}
                </h2>
                <span className="text-xs font-semibold text-stone-500">
                  {t("點選可對應地圖")}
                </span>
              </div>

              {visibleEvents.length === 0 ? (
                <p className="text-sm text-stone-600 py-2">
                  {t("此日期目前沒有可顯示於地圖的定位點位。")}
                </p>
              ) : (
                <ol className="divide-y divide-stone-100">
                  {visibleEvents.map((ev, index) => {
                    const isSelected = ev.id === selectedEventId;
                    const yardsToNext = segmentAfterByEventId.get(ev.id);
                    const isPenalty = ev.tag_kind === "penalty";
                    return (
                      <li key={ev.id} className="py-2 first:pt-0 last:pb-0">
                        <button
                          type="button"
                          onClick={() => handleSelectFromList(ev.id)}
                          className={`w-full text-left rounded-xl px-3 py-2.5 transition-colors cursor-pointer ${
                            isSelected
                              ? "bg-emerald-50 border border-emerald-400"
                              : "hover:bg-stone-50 border border-transparent"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span
                                className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-xs font-extrabold shrink-0 ${
                                  isPenalty
                                    ? "bg-red-600 text-white"
                                    : "bg-emerald-800 text-white"
                                }`}
                              >
                                {isPenalty ? "▲" : index + 1}
                              </span>
                              <span className="font-bold text-sm text-stone-950 truncate">
                                {t(getMapEventLabel(ev))}
                              </span>
                              {ev.is_moved && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[11px] font-bold shrink-0">
                                  {t("已移動")}
                                </span>
                              )}
                            </div>
                            <span className="text-xs font-mono text-stone-500 shrink-0">
                              {t(formatLocalTime(ev.utc_time))}
                            </span>
                          </div>
                          {typeof yardsToNext === "number" && (
                            <p className="text-xs font-bold text-emerald-800 mt-1 pl-8">
                              {t("↓ 下一點 {distance}", { distance: t(formatDistance(yardsToNext, unit)) })}
                            </p>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>

            {/* 2. 已隱藏點位清單（可隨時還原） */}
            <section
              aria-label={t("已隱藏點位清單")}
              data-testid="hidden-points-section"
              className="bg-white rounded-2xl p-4 shadow-sm border border-stone-200 space-y-2.5"
            >
              <h2 className="text-base font-extrabold text-stone-950">
                {t("已隱藏點位（{n}）", { n: hiddenEvents.length })}
              </h2>
              {hiddenEvents.length === 0 ? (
                <p className="text-xs text-stone-500">{t("目前沒有隱藏任何點位。")}</p>
              ) : (
                <ul className="space-y-2">
                  {hiddenEvents.map((ev) => (
                    <li
                      key={ev.id}
                      className="rounded-xl bg-stone-50 border border-stone-200 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-stone-900">
                          {ev.tag_kind === "penalty" ? "▲ " : ""}
                          {t(getMapEventLabel(ev))}
                          {ev.is_moved ? t("（已微調位置）") : ""}
                        </p>
                        <p className="text-xs text-stone-500">
                          {t(formatLocalTime(ev.utc_time))} ·{" "}
                          {formatCoord(ev.current_lat, ev.current_lon)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {ev.is_moved && (
                          <button
                            type="button"
                            disabled={savingEventId === ev.id}
                            onClick={() =>
                              void runAdjustment(
                                ev.id,
                                { action: "reset" },
                                "已還原隱藏點之原始座標",
                              )
                            }
                            className="min-h-[36px] px-3 rounded-lg bg-amber-100 text-amber-950 text-xs font-bold cursor-pointer"
                          >
                            {t("還原位置")}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={savingEventId === ev.id}
                          onClick={() =>
                            void runAdjustment(
                              ev.id,
                              { action: "show" },
                              "已還原顯示此點並重算距離",
                            )
                          }
                          className="min-h-[36px] px-3 rounded-lg bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                        >
                          {t("還原顯示")}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* 3. 無定位紀錄清單（不畫點、不連線、不可拖曳） */}
            <section
              aria-label={t("無定位紀錄清單")}
              data-testid="no-location-section"
              className="bg-white rounded-2xl p-4 shadow-sm border border-stone-200 space-y-2.5"
            >
              <div className="space-y-0.5">
                <h2 className="text-base font-extrabold text-stone-950">
                  {t("無定位紀錄（{n}）", { n: noLocationEvents.length })}
                </h2>
                <p className="text-xs text-stone-500">
                  {t("無 GPS 座標，只列在清單，不畫點、不連線，也不能拖曳。")}
                </p>
              </div>
              {noLocationEvents.length === 0 ? (
                <p className="text-xs text-stone-500">{t("本日無缺少定位的紀錄。")}</p>
              ) : (
                <ul className="space-y-2">
                  {noLocationEvents.map((ev) => (
                    <li
                      key={ev.id}
                      className="rounded-xl bg-stone-50 border border-stone-200 px-3 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-stone-900">
                          {ev.tag_kind === "penalty" ? "▲ " : ""}
                          {t(getMapEventLabel(ev))}
                        </p>
                        <p className="text-xs text-stone-500 font-mono">
                          {t("{uid} · 無座標", { uid: ev.tag_uid })}
                        </p>
                      </div>
                      <span className="text-xs font-mono text-stone-500 shrink-0">
                        {t(formatLocalTime(ev.utc_time))}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* 4. 時間不明清單（utc_time 為空，依 received_at 歸日，不連線） */}
            <section
              aria-label={t("時間不明清單")}
              data-testid="unknown-time-section"
              className="bg-white rounded-2xl p-4 shadow-sm border border-stone-200 space-y-2.5"
            >
              <div className="space-y-0.5">
                <h2 className="text-base font-extrabold text-stone-950">
                  {t("時間不明（{n}）", { n: unknownTimeEvents.length })}
                </h2>
                <p className="text-xs text-stone-500">
                  {t("衛星時間為空，依伺服器收到時間歸入本日，只列在清單，不連線。")}
                </p>
              </div>
              {unknownTimeEvents.length === 0 ? (
                <p className="text-xs text-stone-500">{t("本日無時間不明紀錄。")}</p>
              ) : (
                <ul className="space-y-2">
                  {unknownTimeEvents.map((ev) => (
                    <li
                      key={ev.id}
                      className="rounded-xl bg-stone-50 border border-stone-200 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-stone-900">
                          {ev.tag_kind === "penalty" ? "▲ " : ""}
                          {t(getMapEventLabel(ev))}
                        </p>
                        <p className="text-xs text-stone-500 font-mono">
                          {ev.tag_uid} · {formatCoord(ev.original_lat, ev.original_lon)}
                        </p>
                      </div>
                      <span className="text-xs text-stone-500 shrink-0">
                        {t("收到：{time}", { time: t(formatLocalTime(ev.received_at)) })}
                      </span>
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
