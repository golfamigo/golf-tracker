"use client";

import { progressRows, progressText } from "../lib/progress.mjs";
import type { CoachReport, LeakCode } from "../lib/stats-client.mjs";
import { useLang } from "./useLang";

const LEAKS: Record<LeakCode, { title: string; practice: string }> = {
  tee_penalty: {
    title: "開球就罰桿",
    practice: "開球改拿最有把握的球桿，瞄準寬的那一邊。",
  },
  other_penalty: {
    title: "半路罰桿",
    practice: "前面有水或界外時，先打到安全的地方，不硬過。",
  },
  three_putt: {
    title: "三推以上",
    practice: "下場前練十分鐘長推，目標是第一推停在洞口一步內。",
  },
  short_game: {
    title: "果嶺邊打不只一下",
    practice: "固定用一支挖起桿練果嶺旁三十步內的切球，先求上果嶺，不求靠洞。",
  },
  mishit: {
    title: "沒打好，距離不到平常四成",
    practice: "練半揮桿，先求紮實打到球，再求遠。",
  },
};

export function LeakList({ report }: { report: CoachReport }) {
  const { t } = useLang();
  if (report.rounds_used === 0) {
    return (
      <p className="text-sm text-stone-600">
        {report.rounds_played === 0
          ? t("打完第一場就會出現。")
          : t("紀錄還不夠：一場至少要記 {n} 洞才算得出來。", { n: report.min_holes })}
      </p>
    );
  }
  if (report.leaks.length === 0) {
    return <p className="text-sm text-stone-600">{t("最近沒有明顯掉桿的地方，繼續保持。")}</p>;
  }
  return (
    <ol className="space-y-2.5">
      {report.leaks.map((leak, index) => (
        <li key={leak.code} className="rounded-2xl bg-stone-100 p-3">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-lg font-bold text-stone-950">
              {index + 1}. {t(LEAKS[leak.code].title)}
            </p>
            <p className="shrink-0 text-base font-extrabold text-rose-800">
              {t("每場約 {n} 桿", { n: leak.strokes_per_18 })}
            </p>
          </div>
          <p className="text-sm text-stone-700 mt-1">{t("下次練：")}{t(LEAKS[leak.code].practice)}</p>
        </li>
      ))}
    </ol>
  );
}

export function Progress({ report }: { report: CoachReport }) {
  const { t } = useLang();
  // 換算成 18 洞才能互相比較
  const rows = progressRows(report.trend, report.min_holes);
  const summary = progressText(rows, report.min_holes);
  if (rows.length === 0) {
    return <p className="text-sm text-stone-600">{t(summary)}</p>;
  }
  const max = Math.max(...rows.map((r) => r.per18));
  return (
    <div className="space-y-2">
      <p className="text-base font-semibold text-stone-800">{t(summary)}</p>
      <ul className="space-y-1.5">
        {rows.map((round) => (
          <li key={round.round_id} className="flex items-center gap-2 text-sm text-stone-800">
            <span className="w-14 shrink-0">
              {new Date(round.started_at).toLocaleDateString(undefined, {
                month: "numeric",
                day: "numeric",
              })}
            </span>
            <span
              aria-hidden="true"
              className="h-4 rounded bg-emerald-600"
              style={{ width: `${Math.round((round.per18 / max) * 60)}%` }}
            />
            <span className="font-bold">{round.per18}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-stone-600">
        {t("沒打滿 18 洞的場次按比例換算成 18 洞；不足 {n} 洞的場次不列入。", { n: report.min_holes })}
      </p>
    </div>
  );
}
