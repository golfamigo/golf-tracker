"use client";

import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import {
  applyUndoAcks,
  BUTTON_CLUBS,
  createRepeatGuard,
  createRetryGate,
  loadBag,
  PENALTY_BUTTON,
  pendingUndoSync,
  recordKey,
  PENALTY_TYPES,
  saveBag,
  saveUndoState,
  setUndone,
  summarizeRound,
  syncUndoState,
  toggleBagCode,
  type RoundEntry,
  type UndoState,
} from "../lib/club-buttons.mjs";
import { createCourseLocator, type LocatedCourses } from "../lib/course-locator.mjs";
import { formatAccuracyMeters } from "../lib/location.mjs";
import { postEventAdjustment } from "../lib/map-client.mjs";
import type { TapController, TapControllerState } from "../lib/tap-controller.mjs";
import { fetchEventsPage } from "../lib/uploader.mjs";
import ClubAdvice from "./ClubAdvice";
import { useLang } from "./useLang";

interface ClubPadProps {
  state: TapControllerState;
  controllerRef: RefObject<TapController | null>;
  undoState: UndoState;
  setUndoState: Dispatch<SetStateAction<UndoState>>;
}

function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function describeEntry(entry: RoundEntry): string {
  return entry.binding?.display_name ?? "未綁定貼紙";
}

export default function ClubPad({ state, controllerRef, undoState, setUndoState }: ClubPadProps) {
  const { lang, t } = useLang();
  const [active, setActive] = useState(false);
  const [editing, setEditing] = useState(false);
  const [bag, setBag] = useState<string[]>([]);
  const [hint, setHint] = useState<string | null>(null);
  const [syncTick, setSyncTick] = useState(0);
  const [located, setLocated] = useState<LocatedCourses | null>(null);
  const locatorRef = useRef<ReturnType<typeof createCourseLocator> | null>(null);
  const guardRef = useRef(createRepeatGuard());
  const syncingRef = useRef(false);
  const syncAgainRef = useRef(false);
  const retryGateRef = useRef(createRetryGate());
  const missingRef = useRef(new Set<string>());
  const [missingCount, setMissingCount] = useState(0);

  useEffect(() => {
    setBag(loadBag(safeLocalStorage()));
    // 恢復連線、回到頁面時不用等間隔，立刻再送
    const retry = () => {
      retryGateRef.current.reset();
      setSyncTick((tick) => tick + 1);
    };
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    return () => {
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
    };
  }, []);

  // 重新登入後立刻再送，找不到的紀錄也重新找一次
  useEffect(() => {
    retryGateRef.current.reset();
    missingRef.current.clear();
    setMissingCount(0);
  }, [state.authStatus]);

  // 撤銷／恢復：原始紀錄照常上傳，上傳後再把隱藏狀態告訴伺服器
  useEffect(() => {
    if (syncingRef.current) {
      syncAgainRef.current = true;
      return;
    }
    const waitMs = retryGateRef.current.waitMs(Date.now());
    if (waitMs > 0) {
      const timer = window.setTimeout(() => setSyncTick((tick) => tick + 1), waitMs);
      return () => window.clearTimeout(timer);
    }
    const toSync = Object.fromEntries(
      Object.entries(undoState).filter(([key]) => !missingRef.current.has(key)),
    );
    const wanted = pendingUndoSync(state.records, state.uploadStates, toSync).length;
    if (wanted === 0) return;
    const failed = () => {
      retryGateRef.current.failed(Date.now());
      syncAgainRef.current = true;
    };
    syncingRef.current = true;
    void syncUndoState({
      records: state.records,
      uploadStates: state.uploadStates,
      undoState: toSync,
      fetchPage: (options) => fetchEventsPage(options),
      postAdjustment: ({ eventId, payload }) =>
        postEventAdjustment({ eventId, payload: payload as { action: "hide" | "show" } }),
    })
      .then(({ acks, missing = [] }) => {
        if (missing.length > 0) {
          for (const key of missing) missingRef.current.add(key);
          setMissingCount(missingRef.current.size);
        }
        if (acks.length + missing.length < wanted) failed();
        if (acks.length > 0) {
          setUndoState((previous) => {
            const next = applyUndoAcks(previous, acks);
            saveUndoState(safeLocalStorage(), next);
            return next;
          });
        }
      })
      .catch(() => {
        // 隔一段時間、連上網路或回到頁面時再試
        failed();
      })
      .finally(() => {
        syncingRef.current = false;
        if (syncAgainRef.current) {
          syncAgainRef.current = false;
          setSyncTick((tick) => tick + 1);
        }
      });
  }, [state.records, state.uploadStates, state.authStatus, undoState, syncTick, setUndoState]);

  const summary = summarizeRound(state.records, state.tagBindings, undoState, Date.now());
  const ready = state.isLoaded && !state.loadError;
  const lastLat = summary.lastCounted?.record.lat ?? null;
  const lastLon = summary.lastCounted?.record.lon ?? null;

  // 記到第一桿的位置就自動把這座球場載入；離線時連上網路後再試
  useEffect(() => {
    if (lastLat === null || lastLon === null) return;
    locatorRef.current ??= createCourseLocator({ storage: safeLocalStorage() });
    void locatorRef.current.ensure(lastLat, lastLon).then((result) => {
      if (result.status !== "unavailable") setLocated(result);
    });
  }, [lastLat, lastLon, syncTick, state.authStatus]);

  const start = () => {
    controllerRef.current?.startManualRecording();
    setActive(true);
  };

  const stop = () => {
    controllerRef.current?.stopManualRecording();
    setActive(false);
    setEditing(false);
    setHint(null);
  };

  const press = (uid: string, name: string) => {
    if (!guardRef.current.accept(uid, Date.now())) {
      setHint(t("{name} 剛剛記過了，沒有重複記。", { name: t(name) }));
      return;
    }
    setHint(null);
    controllerRef.current?.recordManualTap(uid);
  };

  const changeUndone = (entry: RoundEntry, undone: boolean) => {
    retryGateRef.current.reset();
    if (missingRef.current.delete(recordKey(entry.record))) {
      setMissingCount(missingRef.current.size);
    }
    setHint(t(undone ? "已撤銷：{name}" : "已恢復：{name}", { name: t(describeEntry(entry)) }));
    setUndoState((previous) => {
      const next = setUndone(previous, entry.record, undone);
      saveUndoState(safeLocalStorage(), next);
      return next;
    });
  };

  const toggleClub = (code: string) => {
    setBag((previous) => {
      const next = toggleBagCode(previous, code);
      if (next.length === 0) {
        return previous;
      }
      saveBag(safeLocalStorage(), next);
      return next;
    });
  };

  const last = summary.lastCounted;

  return (
    <section
      aria-label={t("球桿按鍵記桿")}
      className="bg-white rounded-3xl p-5 shadow-sm border border-stone-200 space-y-4"
    >
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-2xl font-bold text-stone-950">{t("按球桿記桿")}</h2>
          <p className="text-sm text-stone-600 mt-0.5">{t("iPhone、Android 都能用，不需要標籤")}</p>
        </div>
        <p className={`text-right ${lang === "zh" ? "shrink-0" : "max-w-[45%]"}`} aria-live="polite">
          <span className="text-4xl font-extrabold text-emerald-900">{summary.strokes}</span>
          <span className="text-base font-semibold ml-1">{t("桿")}</span>
          <span className="block text-sm text-stone-600">
            {t("本場・推桿 {putts}・罰桿 {penalties}", { putts: summary.putts, penalties: summary.penalties })}
          </span>
        </p>
      </div>

      {!active ? (
        <button
          type="button"
          onClick={start}
          disabled={!ready}
          className="w-full min-h-[64px] rounded-2xl bg-emerald-700 active:bg-emerald-800 disabled:bg-emerald-600/70 text-white text-2xl font-bold shadow-md cursor-pointer"
        >
          {t("開始記桿")}
        </button>
      ) : (
        <>
          {state.locationNotice && (
            <p
              className={`rounded-xl px-4 py-2.5 text-sm font-medium border ${
                state.locationNotice.kind === "ready"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-950"
                  : "bg-amber-50 border-amber-300 text-amber-950"
              }`}
            >
              {t(state.locationNotice.text)}
            </p>
          )}

          {located && (
            <p className="text-sm text-stone-700">
              {located.status === "ready" ? (
                <>
                  {t("球場：{name}", { name: located.courses[0]?.name ?? "" })}（
                  <a
                    href="https://www.openstreetmap.org/copyright"
                    target="_blank"
                    rel="noreferrer"
                    className="underline"
                  >
                    {t(located.courses[0]?.attribution ?? "© OpenStreetMap 貢獻者")}
                  </a>
                  ）
                </>
              ) : (
                t("OpenStreetMap 還沒有這座球場的球洞圖，照樣記桿計分。")
              )}
            </p>
          )}

          <div className="grid grid-cols-3 gap-2">
            {BUTTON_CLUBS.filter((club) => bag.includes(club.code ?? "")).map((club) => (
              <button
                key={club.uid}
                type="button"
                onClick={() => press(club.uid, club.name)}
                disabled={!ready}
                className="min-h-[64px] rounded-2xl bg-emerald-700 active:bg-emerald-900 text-white text-xl font-bold cursor-pointer touch-manipulation"
              >
                {t(club.name)}
              </button>
            ))}
          </div>

          <fieldset className="space-y-2">
            <legend className="text-base font-bold text-stone-900">{t("罰桿（沙坑不罰桿）")}</legend>
            <div className={`grid gap-2 mt-1 ${lang === "zh" ? "grid-cols-4" : "grid-cols-2"}`}>
              {PENALTY_TYPES.filter((type) => type.strokes === 1).map((type) => (
                <button
                  key={type.uid}
                  type="button"
                  onClick={() => press(type.uid, type.name)}
                  disabled={!ready}
                  className="min-h-[56px] px-1 rounded-2xl bg-rose-600 active:bg-rose-800 text-white text-base font-bold leading-tight cursor-pointer touch-manipulation"
                >
                  {t(type.name)}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2">
              {PENALTY_TYPES.filter((type) => type.strokes === 2).map((type) => (
                <button
                  key={type.uid}
                  type="button"
                  onClick={() => press(type.uid, type.name)}
                  disabled={!ready}
                  className="min-h-[56px] px-2 py-1.5 rounded-2xl border border-rose-600 text-rose-800 text-base font-bold leading-tight cursor-pointer touch-manipulation"
                >
                  {t(type.name)}
                  <span className="block text-sm font-semibold">{t("前方拋球")}</span>
                </button>
              ))}
            </div>
          </fieldset>

          {hint ? (
            <p className="text-base font-semibold text-stone-800" role="status">
              {hint}
            </p>
          ) : (
            last && (
              <p className="text-base font-semibold text-stone-800" role="status">
                {t("剛記的：{name}", { name: t(describeEntry(last)) })}・
                {last.record.lat !== null && last.record.accuracy_m !== null
                  ? t("有位置（±{n} 公尺）", { n: formatAccuracyMeters(last.record.accuracy_m) })
                  : t("沒有位置")}
              </p>
            )
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => last && changeUndone(last, true)}
              disabled={!last}
              className="flex-1 min-h-[52px] rounded-xl bg-stone-200 active:bg-stone-300 disabled:opacity-50 text-stone-900 text-lg font-bold cursor-pointer"
            >
              {last ? t("撤銷 {name}", { name: t(describeEntry(last)) }) : t("撤銷上一筆")}
            </button>
            {summary.lastUndone && (
              <button
                type="button"
                onClick={() => summary.lastUndone && changeUndone(summary.lastUndone, false)}
                className="min-h-[52px] px-4 rounded-xl border border-stone-300 text-stone-800 text-base font-semibold cursor-pointer"
              >
                {t("恢復 {name}", { name: t(describeEntry(summary.lastUndone)) })}
              </button>
            )}
          </div>

          {summary.unbound > 0 && (
            <p className="text-sm text-amber-900">
              {t("另有 {n} 筆未綁定貼紙，沒有算進桿數。", { n: summary.unbound })}
            </p>
          )}
          {missingCount > 0 && (
            <p className="text-sm font-medium text-amber-900" role="status">
              {t("有 {n} 筆撤銷在伺服器找不到對應紀錄，成績頁可能還是會算進去。請到事件清單確認。", { n: missingCount })}
            </p>
          )}

          <ClubAdvice />

          <div className="flex justify-between gap-2">
            <button
              type="button"
              onClick={() => setEditing((value) => !value)}
              className="min-h-[44px] text-base font-semibold text-emerald-800 underline underline-offset-4 cursor-pointer"
            >
              {t(editing ? "選好了" : "調整我的球桿按鍵")}
            </button>
            <button
              type="button"
              onClick={stop}
              className="min-h-[44px] text-base font-semibold text-stone-700 underline underline-offset-4 cursor-pointer"
            >
              {t("結束記桿")}
            </button>
          </div>

          {editing && (
            <div className="grid grid-cols-3 gap-2 border-t border-stone-200 pt-3">
              {BUTTON_CLUBS.map((club) => {
                const selected = bag.includes(club.code ?? "");
                return (
                  <button
                    key={club.uid}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => club.code && toggleClub(club.code)}
                    className={`min-h-[44px] rounded-xl border text-base font-semibold cursor-pointer ${
                      selected
                        ? "bg-emerald-100 border-emerald-600 text-emerald-950"
                        : "bg-white border-stone-300 text-stone-500"
                    }`}
                  >
                    {selected ? "✓ " : ""}
                    {t(club.name)}
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
