"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LeakList, Progress } from "./CoachCards";
import HoleMapPanel from "./HoleMapPanel";
import UnitToggle from "./UnitToggle";
import { sideTendency } from "../lib/advice.mjs";
import {
  fetchCourseMapDetail,
  fetchRoundScorecard,
  fetchRoundsList,
  type CourseMapDetail,
  type RoundScorecard,
  type RoundSummary,
} from "../lib/scorecard-client.mjs";
import { buildShareModel, CARD_HEIGHT, CARD_WIDTH, drawShareCard } from "../lib/share-card.mjs";
import {
  fetchClubStats,
  fetchCoachReport,
  fetchRoundAnalysis,
  saveClubStats,
  type ClubStat,
  type CoachReport,
  type RoundAnalysis,
} from "../lib/stats-client.mjs";
import {
  convertYards,
  formatDistance,
  getUnit,
  unitLabel,
  type DistanceUnit,
} from "../lib/units.mjs";
import { useLang } from "./useLang";
import { translate } from "../lib/i18n.mjs";

const REPLAY_STEP_MS = 900;

function safeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

type Translate = ReturnType<typeof useLang>["t"];

function formatSide(t: Translate, yards: number | null, unit: DistanceUnit): string {
  if (yards === null || yards === 0) return "";
  return t(yards > 0 ? "偏右 {distance}" : "偏左 {distance}", {
    distance: t(formatDistance(Math.abs(yards), unit)),
  });
}

function ClubDistances({ clubs, unit }: { clubs: ClubStat[]; unit: DistanceUnit }) {
  const { t } = useLang();
  if (clubs.length === 0) {
    return <p className="text-sm text-stone-600">{t("還沒有可以算距離的紀錄。")}</p>;
  }
  return (
    <ul className="divide-y divide-stone-200">
      {clubs.map((club) => (
        <li key={club.club_name} className="py-2.5 flex items-baseline justify-between gap-3">
          <div>
            <p className="text-lg font-bold text-stone-950">{t(club.club_name)}</p>
            <p className="text-xs text-stone-600">
              {t("{n} 桿・{range}", {
                n: club.shot_count,
                range: `${convertYards(club.min_yards, unit)}–${t(formatDistance(club.max_yards, unit))}`,
              })}
              {club.side_count > 0 &&
                `・${t("偏左 {left} 次、偏右 {right} 次", { left: club.left_count, right: club.right_count })}`}
              {sideTendency(club) ? `（${t(sideTendency(club)!)}）` : ""}
            </p>
          </div>
          <p className="text-2xl font-extrabold text-emerald-900 shrink-0">
            {convertYards(club.median_yards, unit)}
            <span className="text-sm font-semibold ml-1">{t(unitLabel(unit))}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-stone-100 p-3">
      <p className="text-xs text-stone-600">{label}</p>
      <p className="text-xl font-extrabold text-stone-950">{value}</p>
    </div>
  );
}

const PENALTY_LABELS = [
  ["water", "下水"],
  ["ob", "OB"],
  ["lost", "遺失球"],
  ["hazard", "障礙／不可打"],
  ["other", "未分類"],
] as const;

function AnalysisSummary({ analysis }: { analysis: RoundAnalysis }) {
  const { t, lang } = useLang();
  const comma = lang === "zh" ? "、" : ", ";
  const { fairway, gir } = analysis;
  const penaltyParts = PENALTY_LABELS.filter(([type]) => analysis.penalty_types[type] > 0).map(
    ([type, label]) => t("{name} {n} 次", { name: t(label), n: analysis.penalty_types[type] }),
  );
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        <Fact
          label={t("開球上球道")}
          value={fairway.total ? `${fairway.hit}/${fairway.total}` : t("無法判定")}
        />
        <Fact label={t("標準桿上果嶺")} value={gir.total ? `${gir.hit}/${gir.total}` : t("無法判定")} />
        <Fact label={t("推桿#total")} value={`${analysis.putts}`} />
        <Fact label={t("罰桿#total")} value={`${analysis.penalties}`} />
      </div>
      {(fairway.miss_left > 0 || fairway.miss_right > 0) && (
        <p className="text-sm text-stone-800">
          {t("沒上球道時：偏左 {left} 次、偏右 {right} 次。", { left: fairway.miss_left, right: fairway.miss_right })}
        </p>
      )}
      {penaltyParts.length > 0 && (
        <p className="text-sm text-stone-800">{t("罰桿原因：{list}。", { list: penaltyParts.join(comma) })}</p>
      )}
      {analysis.three_putt_holes.length > 0 && (
        <p className="text-sm text-stone-800">
          {t("三推以上：第 {holes} 洞。", { holes: analysis.three_putt_holes.join(comma) })}
        </p>
      )}
      {analysis.worst_holes.length > 0 && (
        <p className="text-sm text-stone-800">
          {t("掉最多桿：")}
          {analysis.worst_holes.map((h) => t("第 {n} 洞（+{over}）", { n: h.hole_number, over: h.to_par })).join(comma)}
        </p>
      )}
    </div>
  );
}

function ShotReplay({
  scorecard,
  courseMap,
  analysis,
  unit,
}: {
  scorecard: RoundScorecard;
  courseMap: CourseMapDetail | null;
  analysis: RoundAnalysis | null;
  unit: DistanceUnit;
}) {
  const { t } = useLang();
  const playable = useMemo(
    () => scorecard.holes.filter((h) => h.event_ids.length > 0),
    [scorecard],
  );
  const [holeNumber, setHoleNumber] = useState(playable[0]?.hole_number ?? null);
  const [revealed, setRevealed] = useState<number | null>(null);
  const hole = playable.find((h) => h.hole_number === holeNumber) ?? playable[0];
  const events = useMemo(() => {
    const byId = new Map(scorecard.events.map((e) => [e.id, e]));
    return (hole?.event_ids ?? []).flatMap((id) => {
      const event = byId.get(id);
      return event ? [event] : [];
    });
  }, [scorecard, hole]);
  const outlines = useMemo(
    () => courseMap?.outlines.filter((o) => o.hole === hole?.hole_number) ?? null,
    [courseMap, hole],
  );
  const located = events.filter((e) => e.current_lat !== null && e.current_lon !== null).length;
  const playing = revealed !== null && revealed < located;

  useEffect(() => {
    if (!playing) return;
    const timer = window.setTimeout(
      () => setRevealed((n) => (n === null ? n : n + 1)),
      REPLAY_STEP_MS,
    );
    return () => window.clearTimeout(timer);
  }, [playing, revealed]);

  if (!hole) {
    return <p className="text-sm text-stone-600">{t("這場沒有可以回放的紀錄。")}</p>;
  }

  const shotById = new Map(analysis?.shots.map((s) => [s.event_id, s]) ?? []);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {playable.map((h) => (
          <button
            key={h.hole_number}
            type="button"
            aria-pressed={h.hole_number === hole.hole_number}
            onClick={() => {
              setHoleNumber(h.hole_number);
              setRevealed(null);
            }}
            className={`min-h-[40px] min-w-[40px] rounded-lg border text-base font-bold cursor-pointer ${
              h.hole_number === hole.hole_number
                ? "bg-emerald-800 border-emerald-800 text-white"
                : "bg-white border-stone-300 text-stone-800"
            }`}
          >
            {h.hole_number}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={() => setRevealed(1)}
        disabled={located < 2 || playing}
        className="w-full min-h-[48px] rounded-xl bg-emerald-700 disabled:opacity-50 text-white text-lg font-bold cursor-pointer"
      >
        {t(playing ? "回放中…" : "播放這一洞")}
      </button>
      <HoleMapPanel
        hole={hole}
        holeEvents={events}
        holeOutlines={outlines}
        outlineStatus={courseMap ? "ready" : "idle"}
        courseAttribution={scorecard.course?.attribution ?? null}
        revealCount={revealed}
        unit={unit}
      />
      <ol className="text-sm text-stone-800 space-y-1">
        {events.map((event, index) => {
          const shot = shotById.get(event.id);
          return (
            <li key={event.id}>
              {t("第 {n} 筆・{name}", { n: index + 1, name: t(event.tag_name ?? "未綁定貼紙") })}
              {shot ? `・${t(formatDistance(shot.yards, unit))} ${formatSide(t, shot.side_yards, unit)}` : ""}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function ShareCard({
  scorecard,
  analysis,
}: {
  scorecard: RoundScorecard;
  analysis: RoundAnalysis | null;
}) {
  const { t, lang } = useLang();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const context = canvasRef.current?.getContext("2d");
    if (context) drawShareCard(context, buildShareModel(scorecard, analysis, (s, v) => translate(lang, s, v)));
    setMessage(null);
  }, [scorecard, analysis, lang]);

  const share = () => {
    canvasRef.current?.toBlob(async (blob) => {
      if (!blob) {
        setMessage("圖片產生失敗。");
        return;
      }
      const file = new File([blob], `golf-${scorecard.local_date}.png`, { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file] });
        } catch {
          // 使用者取消分享
        }
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = file.name;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setMessage("圖片已下載。");
    }, "image/png");
  };

  return (
    <div className="space-y-3">
      <canvas
        ref={canvasRef}
        width={CARD_WIDTH}
        height={CARD_HEIGHT}
        aria-label={t("成績分享卡預覽")}
        className="w-full h-auto rounded-2xl"
      />
      <button
        type="button"
        onClick={share}
        className="w-full min-h-[52px] rounded-xl bg-emerald-700 text-white text-lg font-bold cursor-pointer"
      >
        {t("分享這張圖")}
      </button>
      {message && <p className="text-sm text-stone-700">{t(message)}</p>}
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="bg-white rounded-3xl p-5 shadow-sm border border-stone-200 space-y-3">
      <h2 className="text-xl font-bold text-stone-950">{title}</h2>
      {children}
    </section>
  );
}

export default function StatsWorkspace() {
  const { t } = useLang();
  const [clubs, setClubs] = useState<ClubStat[] | null>(null);
  const [rounds, setRounds] = useState<RoundSummary[]>([]);
  const [coach, setCoach] = useState<CoachReport | null>(null);
  // 讀不到時要說明原因，不能一直停在「讀取中…」
  const [coachError, setCoachError] = useState<string | null>(null);
  const [clubsError, setClubsError] = useState<string | null>(null);
  const [unit, setUnitState] = useState<DistanceUnit>("yd");
  const [roundId, setRoundId] = useState("");
  const [scorecard, setScorecard] = useState<RoundScorecard | null>(null);
  const [analysis, setAnalysis] = useState<RoundAnalysis | null>(null);
  const [courseMap, setCourseMap] = useState<CourseMapDetail | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const requestRef = useRef(0);

  const openRound = useCallback(async (id: string) => {
    const request = ++requestRef.current;
    setRoundId(id);
    setScorecard(null);
    setAnalysis(null);
    setCourseMap(null);
    if (!id) return;
    const [card, result] = await Promise.all([
      fetchRoundScorecard({ roundId: id }),
      fetchRoundAnalysis(id),
    ]);
    if (request !== requestRef.current) return;
    if (card.kind !== "ok") {
      setMessage(card.message);
      return;
    }
    setMessage(result.kind === "ok" ? null : result.message);
    setScorecard(card.scorecard);
    setAnalysis(result.kind === "ok" ? result.data : null);
    if (card.scorecard.course) {
      const map = await fetchCourseMapDetail({ courseId: card.scorecard.course.course_id });
      if (request === requestRef.current && map.kind === "ok") setCourseMap(map.courseMap);
    }
  }, []);

  useEffect(() => {
    void fetchClubStats().then((result) => {
      if (result.kind === "ok") {
        setClubs(result.data.clubs);
        saveClubStats(safeLocalStorage(), result.data);
      } else {
        setClubsError(result.message);
      }
    });
    setUnitState(getUnit());
    void fetchCoachReport().then((result) => {
      if (result.kind === "ok") setCoach(result.data);
      else setCoachError(result.message);
    });
    void fetchRoundsList().then((result) => {
      if (result.kind !== "ok") {
        setMessage(result.message);
        return;
      }
      setRounds(result.data.rounds);
      if (result.data.rounds.length > 0) void openRound(result.data.rounds[0].round_id);
    });
  }, [openRound]);

  return (
    <main className="min-h-screen bg-stone-100 pb-10">
      <header className="bg-emerald-950 text-white px-4 py-4">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-3">
          <h1 className="text-2xl font-bold">{t("球桿距離與分析")}</h1>
          <nav aria-label={t("主要導覽")} className="flex gap-4 text-sm font-bold text-emerald-200">
            <Link href="/" className="underline underline-offset-4">
              {t("記桿")}
            </Link>
            <Link href="/scorecard" className="underline underline-offset-4">
              {t("成績")}
            </Link>
          </nav>
        </div>
      </header>

      <div className="max-w-lg mx-auto px-4 py-5 space-y-5">
        {message && (
          <p className="rounded-xl bg-amber-50 border border-amber-300 px-4 py-3 text-sm text-amber-950">
            {t(message)}
          </p>
        )}

        <Card title={t("最掉桿的三件事")}>
          {coach ? <LeakList report={coach} /> : <p className="text-sm text-stone-600">{t(coachError ?? "讀取中…")}</p>}
        </Card>

        <Card title={t("進步了沒")}>
          {coach ? <Progress report={coach} /> : <p className="text-sm text-stone-600">{t(coachError ?? "讀取中…")}</p>}
        </Card>

        <Card title={t("各球桿距離")}>
          <UnitToggle unit={unit} onChange={setUnitState} />
          <p className="text-sm text-stone-600">
            {t("大字是中間值。用這支桿的位置到下一桿位置來算，推桿不算。")}
          </p>
          {clubs === null ? (
            <p className="text-sm text-stone-600">{t(clubsError ?? "讀取中…")}</p>
          ) : (
            <ClubDistances clubs={clubs} unit={unit} />
          )}
        </Card>

        {rounds.length > 0 && (
          <label className="block text-base font-bold text-stone-900">
            {t("看哪一場")}
            <select
              value={roundId}
              onChange={(event) => void openRound(event.target.value)}
              className="mt-1 w-full min-h-[48px] rounded-xl border border-stone-300 bg-white px-3 text-base font-normal"
            >
              {rounds.map((round) => (
                <option key={round.round_id} value={round.round_id}>
                  {round.local_date} {round.course_name ?? t("未辨識球場")}
                  {round.total_strokes === null ? "" : t("・{n} 桿", { n: round.total_strokes })}
                </option>
              ))}
            </select>
          </label>
        )}

        {analysis && (
          <Card title={t("賽後分析")}>
            <AnalysisSummary analysis={analysis} />
          </Card>
        )}
        {scorecard && (
          <>
            <Card title={t("擊球回放")}>
              <ShotReplay
                key={scorecard.round_id}
                scorecard={scorecard}
                courseMap={courseMap}
                analysis={analysis}
                unit={unit}
              />
            </Card>
            <Card title={t("分享卡")}>
              <ShareCard scorecard={scorecard} analysis={analysis} />
            </Card>
          </>
        )}
      </div>
    </main>
  );
}
