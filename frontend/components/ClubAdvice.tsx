"use client";

import { useRef, useState } from "react";
import {
  adviseClub,
  greenDistances,
  isOnGreen,
  MIN_SHOTS_FOR_ADVICE,
  nearestHole,
  offCourseMessage,
  sideTendency,
  type ClubAdvice as Advice,
} from "../lib/advice.mjs";
import { createCourseLocator } from "../lib/course-locator.mjs";
import {
  fetchCourseMapDetail,
  fetchCourseMapsList,
  type CourseMapDetail,
  type CourseMapSummary,
} from "../lib/scorecard-client.mjs";
import { fetchClubStats, loadClubStats, saveClubStats, type ClubStat } from "../lib/stats-client.mjs";
import { formatDistance, getUnit, type DistanceUnit } from "../lib/units.mjs";
import UnitToggle from "./UnitToggle";
import { useLang } from "./useLang";

const COURSE_KEY = "golf-tracker-advice-course-v1";

interface Fix {
  lat: number;
  lon: number;
  accuracy: number;
}

function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function currentFix(): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("unsupported"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) =>
        resolve({
          lat: position.coords.latitude,
          lon: position.coords.longitude,
          accuracy: position.coords.accuracy,
        }),
      reject,
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 10_000 },
    );
  });
}

type Translate = ReturnType<typeof useLang>["t"];

function describeClub(t: Translate, club: ClubStat, unit: DistanceUnit): string {
  const tendency = sideTendency(club);
  const values = { name: t(club.club_name), distance: t(formatDistance(club.median_yards, unit)) };
  return tendency
    ? t("{name}（平常 {distance}，{side}）", { ...values, side: t(tendency) })
    : t("{name}（平常 {distance}）", values);
}

function describeAdvice(t: Translate, advice: Advice, unit: DistanceUnit): string {
  switch (advice.kind) {
    case "green":
      return t("已經在果嶺上或果嶺邊，推桿不做建議。");
    case "no_data":
      return t("紀錄還不夠：同一支球桿至少要有 {n} 桿有距離的紀錄。", { n: MIN_SHOTS_FOR_ADVICE });
    case "long":
      return t("一桿打不到果嶺，您打最遠的是 {club}。", { club: describeClub(t, advice.club, unit) });
    case "short":
      return t("比您最短的 {club} 近很多，請自己控制力道。", { club: describeClub(t, advice.club, unit) });
    default:
      return t("建議 {club}", { club: describeClub(t, advice.club, unit) });
  }
}

export default function ClubAdvice() {
  const { t } = useLang();
  const [open, setOpen] = useState(false);
  const [courses, setCourses] = useState<Pick<CourseMapSummary, "course_id" | "name">[]>([]);
  const locatorRef = useRef<ReturnType<typeof createCourseLocator> | null>(null);
  const [courseId, setCourseId] = useState("");
  const [courseMap, setCourseMap] = useState<CourseMapDetail | null>(null);
  const [clubs, setClubs] = useState<ClubStat[]>([]);
  const [fix, setFix] = useState<Fix | null>(null);
  const [holeNumber, setHoleNumber] = useState<number | null>(null);
  // 定位後附近沒有任何球場圖：不再顯示上次那座的名稱
  const [noCourseHere, setNoCourseHere] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [unit, setUnitState] = useState<DistanceUnit>("yd");

  const chooseCourse = async (id: string): Promise<CourseMapDetail | null> => {
    setCourseId(id);
    setCourseMap(null);
    setFix(null);
    setHoleNumber(null);
    setNoCourseHere(false);
    if (!id) return null;
    safeLocalStorage()?.setItem(COURSE_KEY, id);
    const result = await fetchCourseMapDetail({ courseId: id });
    if (result.kind === "ok") {
      setCourseMap(result.courseMap);
      setMessage(null);
      return result.courseMap;
    }
    setMessage(result.message);
    return null;
  };

  const openPanel = async () => {
    setOpen(true);
    setMessage(null);
    setUnitState(getUnit());
    const cached = loadClubStats(safeLocalStorage());
    if (cached) setClubs(cached);
    void fetchClubStats().then((result) => {
      if (result.kind === "ok") {
        setClubs(result.data.clubs);
        saveClubStats(safeLocalStorage(), result.data);
      } else if (!cached) {
        setMessage(result.message);
      }
    });
    if (courseMap) return;
    const list = await fetchCourseMapsList();
    if (list.kind !== "ok") {
      setMessage(list.message);
      return;
    }
    setCourses(list.data.courses);
    const saved = safeLocalStorage()?.getItem(COURSE_KEY) ?? "";
    const initial = list.data.courses.some((c) => c.course_id === saved)
      ? saved
      : list.data.courses.length === 1
        ? list.data.courses[0].course_id
        : "";
    if (initial) await chooseCourse(initial);
  };

  const locate = async () => {
    setBusy(true);
    setMessage(null);
    let next: Fix;
    try {
      next = await currentFix();
    } catch {
      setFix(null);
      setMessage("拿不到目前位置，請確認定位權限後再試。");
      setBusy(false);
      return;
    }
    // 依位置自動選球場；離線時沿用目前選的
    locatorRef.current ??= createCourseLocator({ storage: safeLocalStorage() });
    const found = await locatorRef.current.ensure(next.lat, next.lon);
    let map = courseMap;
    if (found.status === "ready") {
      setCourses(found.courses);
      if (!map || !found.courses.some((c) => c.course_id === map?.course_id)) {
        map = await chooseCourse(found.courses[0].course_id);
      }
    }
    const nearestNumber = map ? nearestHole(map.holes, next.lat, next.lon) : null;
    setFix(next);
    setHoleNumber(nearestNumber);
    setNoCourseHere(nearestNumber === null && found.status !== "ready");
    if (nearestNumber !== null) {
      // 站在目前這座球場上
    } else if (map && found.status === "ready") {
      setMessage(offCourseMessage(found.courses.length));
    } else {
      setMessage(
        found.status === "not_found"
          ? "OpenStreetMap 還沒有這座球場的球洞圖，沒辦法算到果嶺的距離；記桿和計分照常。"
          : "球場圖暫時載不到，請稍後再試。",
      );
    }
    setBusy(false);
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => void openPanel()}
        className="w-full min-h-[48px] rounded-xl border border-emerald-700 text-emerald-900 text-lg font-bold cursor-pointer"
      >
        {t("看球桿建議")}
      </button>
    );
  }

  const hole = courseMap?.holes.find((h) => h.hole === holeNumber);
  const distances = fix && hole ? greenDistances(hole, fix.lat, fix.lon) : [];
  // 左右雙果嶺時以較近的果嶺給建議，兩邊距離都會列出
  const nearest = [...distances].sort((a, b) => a.yards - b.yards)[0];
  const advice =
    fix && courseMap && hole && nearest
      ? adviseClub({
          yards: nearest.yards,
          onGreen: isOnGreen(courseMap.outlines, hole.hole, fix.lat, fix.lon),
          clubs,
        })
      : null;

  return (
    <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 space-y-3">
      {courses.length > 1 && (
        <label className="block text-sm font-semibold text-stone-800">
          {t("球場")}
          <select
            value={courseId}
            onChange={(event) => void chooseCourse(event.target.value)}
            className="mt-1 w-full min-h-[44px] rounded-xl border border-stone-300 bg-white px-3 text-base"
          >
            <option value="">{t("請選擇球場")}</option>
            {courses.map((c) => (
              <option key={c.course_id} value={c.course_id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}

      {courseMap && (
        <p className="text-base font-bold text-stone-950">
          {noCourseHere ? t("目前位置附近沒有球場圖") : t("目前使用的球場：{name}", { name: courseMap.name })}
        </p>
      )}

      <button
        type="button"
        onClick={() => void locate()}
        disabled={busy}
        className="w-full min-h-[52px] rounded-xl bg-emerald-800 disabled:opacity-60 text-white text-lg font-bold cursor-pointer"
      >
        {t(busy ? "定位中…" : "用目前位置算")}
      </button>

      {hole && fix && (
        <div className="space-y-1.5" role="status">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-label={t("上一洞")}
              onClick={() => setHoleNumber(Math.max(1, hole.hole - 1))}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-white border border-stone-300 text-lg font-bold cursor-pointer"
            >
              ‹
            </button>
            <p className="text-center text-base font-bold text-stone-950">
              {t("第 {n} 洞・到果嶺中心", { n: hole.hole })}{" "}
              {distances
                .map(
                  (d) =>
                    `${d.label === "left" ? `${t("左")} ` : d.label === "right" ? `${t("右")} ` : ""}${t(formatDistance(d.yards, unit))}`,
                )
                .join("／")}
            </p>
            <button
              type="button"
              aria-label={t("下一洞")}
              onClick={() => setHoleNumber(Math.min(courseMap?.hole_count ?? 18, hole.hole + 1))}
              className="min-h-[44px] min-w-[44px] rounded-xl bg-white border border-stone-300 text-lg font-bold cursor-pointer"
            >
              ›
            </button>
          </div>
          {advice && (
            <p className="text-xl font-extrabold text-emerald-950 text-center">
              {describeAdvice(t, advice, unit)}
            </p>
          )}
          {advice?.kind === "club" && (advice.longer || advice.shorter) && (
            <p className="text-sm text-stone-700 text-center">
              {[advice.longer, advice.shorter]
                .filter((c): c is ClubStat => c !== null)
                .map((c) => describeClub(t, c, unit))
                .join("；")}
            </p>
          )}
          <p className="text-xs text-stone-600 text-center">
            {t("定位誤差約 ±{n} 公尺", { n: Math.round(fix.accuracy) })}
          </p>
        </div>
      )}

      {message && <p className="text-sm font-medium text-amber-900">{t(message)}</p>}
      <UnitToggle unit={unit} onChange={setUnitState} />
      {courseMap && !noCourseHere && (
        <p className="text-xs text-stone-600">
          {t("球場圖：")}
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer"
            className="underline"
          >
            {t(courseMap.attribution)}
          </a>
        </p>
      )}

      <button
        type="button"
        onClick={() => setOpen(false)}
        className="text-base font-semibold text-emerald-800 underline underline-offset-4 cursor-pointer"
      >
        {t("收起建議")}
      </button>
    </div>
  );
}
