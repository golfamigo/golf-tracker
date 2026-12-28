/**
 * 「進步了沒」的結論。只收洞數足夠的場次（舊到新），換算成 18 洞比較。
 * 場次多時比前後幾場的平均，避免單場失常翻轉結論。
 */

export const MAX_COMPARE_ROUNDS = 3;

export function progressRows(trend, minHoles) {
  return (trend ?? []).flatMap((round) =>
    round.strokes === null || round.holes_played < minHoles
      ? []
      : [{ ...round, per18: Math.round((round.strokes * 18) / round.holes_played) }],
  );
}

const average = (rows) => rows.reduce((sum, r) => sum + r.per18, 0) / rows.length;

export function progressText(rows, minHoles) {
  if (rows.length < 2) {
    return rows.length === 0
      ? `打滿 ${minHoles} 洞的場次滿兩場，才比得出進步或退步。`
      : `再打一場滿 ${minHoles} 洞的球，就能比出進步或退步。`;
  }
  const count = Math.min(MAX_COMPARE_ROUNDS, Math.floor(rows.length / 2));
  const change = Math.round(average(rows.slice(-count)) - average(rows.slice(0, count)));
  const amount = Math.abs(change);
  if (count === 1) {
    // 只比最早和最近這兩場
    const ago = rows.length - 1;
    if (change === 0) return `最近一場和 ${ago} 場前一樣。`;
    return `最近一場比 ${ago} 場前${change < 0 ? "少" : "多"}了 ${amount} 桿（只比這兩場）。`;
  }
  if (change === 0) return `最近 ${count} 場平均和最早 ${count} 場一樣。`;
  return `最近 ${count} 場平均比最早 ${count} 場${change < 0 ? "少" : "多"} ${amount} 桿。`;
}
