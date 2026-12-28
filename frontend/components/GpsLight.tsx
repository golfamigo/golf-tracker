"use client";

import type { LocationNotice } from "../lib/location.mjs";
import { useLang } from "./useLang";

// 燈號旁一定有文字，分不清紅綠也看得懂
const STYLES = {
  green: { box: "bg-emerald-50 border-emerald-300 text-emerald-950", dot: "bg-emerald-500" },
  yellow: { box: "bg-yellow-50 border-yellow-400 text-yellow-950", dot: "bg-yellow-400 border border-yellow-600" },
  red: { box: "bg-red-50 border-red-300 text-red-950", dot: "bg-red-600" },
};

export default function GpsLight({ notice }: { notice: LocationNotice }) {
  const { t } = useLang();
  const style = STYLES[notice.light];
  return (
    <div className={`flex items-start gap-3 rounded-xl px-4 py-3 border ${style.box}`} data-testid={`gps-light-${notice.light}`}>
      <span aria-hidden="true" className={`mt-0.5 h-6 w-6 shrink-0 rounded-full ${style.dot}`} />
      <p className="min-w-0 text-sm font-medium">
        <span className="block text-lg font-bold leading-tight">{t(notice.label)}</span>
        {t(notice.text)}
      </p>
    </div>
  );
}
