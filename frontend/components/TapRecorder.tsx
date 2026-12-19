"use client";

import { useEffect, useRef, useState } from "react";
import { describeLocationStatus } from "../lib/errors.mjs";
import { formatAccuracyMeters, LocationTracker } from "../lib/location.mjs";
import { createIndexedDbTapStore } from "../lib/storage.mjs";
import {
  TapController,
  type NdefReaderLike,
  type TapControllerState,
} from "../lib/tap-controller.mjs";

type NdefReaderConstructor = new () => NdefReaderLike;

const INITIAL_STATE: TapControllerState = {
  status: "idle",
  isLoaded: false,
  isBusySaving: false,
  records: [],
  totalCount: 0,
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
  const controllerRef = useRef<TapController | null>(null);
  const [state, setState] = useState<TapControllerState>(INITIAL_STATE);

  useEffect(() => {
    const win = window as Window & { NDEFReader?: NdefReaderConstructor };
    const store = createIndexedDbTapStore(window.indexedDB);
    const locationTracker = new LocationTracker({
      geolocation: navigator.geolocation ?? null,
    });
    const controller = new TapController({
      store,
      isSecureContext: window.isSecureContext,
      createNdefReader: () => {
        if (typeof win.NDEFReader !== "function") {
          return null;
        }
        return new win.NDEFReader();
      },
      locationTracker,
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
    void controller.init();

    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, []);

  const handleStart = () => {
    void controllerRef.current?.startScanning();
  };

  const handleStop = () => {
    controllerRef.current?.stopScanning();
  };

  const isScanning = state.status === "scanning";
  const isStarting = state.status === "starting";

  return (
    <main className="min-h-screen bg-stone-100 text-stone-950">
      <header className="bg-emerald-950 text-white px-5 pt-6 pb-5 shadow-md">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold tracking-wider text-emerald-300">
              Golf Tracker
            </p>
            <h1 className="text-3xl font-bold tracking-tight mt-0.5">
              NFC 刷標籤紀錄
            </h1>
          </div>
          <div
            className="bg-emerald-900 border border-emerald-700 rounded-2xl px-4 py-2 text-right shrink-0"
            aria-live="polite"
          >
            <p className="text-xs text-emerald-200 font-medium">總筆數</p>
            <p className="text-3xl font-extrabold leading-none mt-1">
              {state.totalCount}
              <span className="text-base font-semibold ml-1">筆</span>
            </p>
          </div>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-5 space-y-5">
        <section
          aria-label="感應控制"
          className="bg-white rounded-3xl p-5 shadow-sm border border-stone-200 space-y-4"
        >
          {!isScanning ? (
            <button
              type="button"
              onClick={handleStart}
              disabled={isStarting}
              className="w-full min-h-[72px] rounded-2xl bg-emerald-700 active:bg-emerald-800 disabled:bg-emerald-600/70 text-white text-2xl font-bold tracking-wide shadow-md transition-colors cursor-pointer"
            >
              {isStarting ? "正在啟動 NFC…" : "開始刷標籤"}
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
                    感應中・請碰標籤
                  </p>
                  <p className="text-base text-emerald-900 mt-0.5">
                    手機背面輕碰 NFC 標籤就會直接存檔
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleStop}
                className="w-full min-h-[52px] rounded-xl bg-stone-200 active:bg-stone-300 text-stone-900 text-lg font-semibold transition-colors cursor-pointer"
              >
                停止感應
              </button>
            </div>
          )}

          {state.isBusySaving && (
            <p
              className="text-lg font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5"
              role="status"
            >
              正在寫入紀錄，請稍候…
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
              {state.locationNotice.text}
            </div>
          )}
        </section>

        {state.banner && (
          <section
            role={state.banner.kind === "error" ? "alert" : "status"}
            aria-live="assertive"
            className={`rounded-2xl p-4 border-2 shadow-sm ${
              state.banner.kind === "success"
                ? "bg-emerald-50 border-emerald-600 text-emerald-950"
                : state.banner.kind === "error"
                  ? "bg-red-50 border-red-600 text-red-950"
                  : "bg-sky-50 border-sky-500 text-sky-950"
            }`}
          >
            <p className="text-xl font-bold">{state.banner.title}</p>
            <p className="text-base mt-1 leading-relaxed">
              {state.banner.detail}
            </p>
          </section>
        )}

        <section aria-label="刷卡紀錄清單" className="space-y-3 pb-8">
          <div className="flex items-baseline justify-between px-1">
            <h2 className="text-2xl font-bold text-stone-950">
              刷卡紀錄（最新在最上）
            </h2>
            <span className="text-lg font-bold text-emerald-900">
              共 {state.totalCount} 筆
            </span>
          </div>

          {!state.isLoaded ? (
            <div className="bg-white rounded-2xl p-6 border border-stone-200 text-lg text-stone-700">
              正在讀取手機裡的紀錄…
            </div>
          ) : state.records.length === 0 ? (
            <div className="bg-white rounded-2xl p-6 border border-stone-200 text-lg text-stone-700 leading-relaxed">
              目前還沒有紀錄。按下上方「開始刷標籤」後，將手機背面靠近 NFC 標籤就會出現在這裡。
            </div>
          ) : (
            <ol className="space-y-3">
              {state.records.map((record, index) => {
                const isLatest = index === 0;
                const hasLocation =
                  record.lat !== null &&
                  record.lon !== null &&
                  record.accuracy_m !== null;

                return (
                  <li
                    key={record.seq}
                    className={`bg-white rounded-2xl p-4 shadow-sm border-2 space-y-2.5 ${
                      isLatest ? "border-emerald-600" : "border-stone-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-lg font-extrabold text-emerald-900">
                          #{record.seq}
                        </span>
                        {isLatest && (
                          <span className="text-sm font-bold bg-emerald-700 text-white px-2.5 py-0.5 rounded-full">
                            最新
                          </span>
                        )}
                      </div>
                      <time
                        dateTime={record.utc_time}
                        className="text-base font-semibold text-stone-700"
                      >
                        {formatLocalDateTime(record.utc_time)}
                      </time>
                    </div>

                    <div className="bg-stone-50 rounded-xl px-3.5 py-2.5 border border-stone-200">
                      <p className="text-xs font-semibold text-stone-600">
                        標籤 UID
                      </p>
                      <p className="font-mono text-2xl font-bold tracking-wider text-stone-950 break-all mt-0.5">
                        {record.tag_uid}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <div>
                        <p className="text-xs font-semibold text-stone-600">
                          位置
                        </p>
                        {hasLocation ? (
                          <p className="font-mono text-lg font-semibold text-stone-900 mt-0.5">
                            {record.lat!.toFixed(5)}, {record.lon!.toFixed(5)}
                          </p>
                        ) : (
                          <p className="text-xl font-bold text-amber-800 mt-0.5">
                            無定位
                          </p>
                        )}
                      </div>

                      {hasLocation ? (
                        <span className="text-base font-bold bg-emerald-100 text-emerald-950 px-3 py-1 rounded-xl">
                          誤差 ±{formatAccuracyMeters(record.accuracy_m!)} 公尺
                        </span>
                      ) : (
                        <span className="text-sm font-semibold bg-amber-100 text-amber-950 px-3 py-1 rounded-xl">
                          {describeLocationStatus(record.location_status)}
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </main>
  );
}
