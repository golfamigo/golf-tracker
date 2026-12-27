"use client";

import type { CoachReport, LeakCode } from "../lib/stats-client.mjs";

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
    practice: "固定用一支挖起桿練三十碼內切球，先求上果嶺，不求靠洞。",
  },
  mishit: {
    title: "沒打好，距離不到平常四成",
    practice: "練半揮桿，先求紮實打到球，再求遠。",
  },
};

export function LeakList({ report }: { report: CoachReport }) {
  if (report.rounds_used === 0) {
    return <p className="text-sm text-stone-600">打完第一場就會出現。</p>;
  }
  if (report.leaks.length === 0) {
    return <p className="text-sm text-stone-600">最近沒有明顯掉桿的地方，繼續保持。</p>;
  }
  return (
    <ol className="space-y-2.5">
      {report.leaks.map((leak, index) => (
        <li key={leak.code} className="rounded-2xl bg-stone-100 p-3">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-lg font-bold text-stone-950">
              {index + 1}. {LEAKS[leak.code].title}
            </p>
            <p className="shrink-0 text-base font-extrabold text-rose-800">
              每場約 {leak.strokes_per_18} 桿
            </p>
          </div>
          <p className="text-sm text-stone-700 mt-1">下次練：{LEAKS[leak.code].practice}</p>
        </li>
      ))}
    </ol>
  );
}

export function Progress({ report }: { report: CoachReport }) {
  // 換算成 18 洞才能互相比較
  const rows = report.trend.flatMap((round) =>
    round.strokes === null || round.holes_played === 0
      ? []
      : [{ ...round, per18: Math.round((round.strokes * 18) / round.holes_played) }],
  );
  if (rows.length === 0) {
    return <p className="text-sm text-stone-600">還沒有成績。</p>;
  }
  const max = Math.max(...rows.map((r) => r.per18));
  const first = rows[0];
  const last = rows[rows.length - 1];
  const change = last.per18 - first.per18;
  return (
    <div className="space-y-2">
      {rows.length > 1 && (
        <p className="text-base font-semibold text-stone-800">
          {change < 0
            ? `比 ${rows.length} 場前少了 ${-change} 桿。`
            : change > 0
              ? `比 ${rows.length} 場前多了 ${change} 桿。`
              : `和 ${rows.length} 場前一樣。`}
        </p>
      )}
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
      <p className="text-xs text-stone-600">沒打滿 18 洞的場次，按比例換算成 18 洞。</p>
    </div>
  );
}
