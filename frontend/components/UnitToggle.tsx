"use client";

import { setUnit, type DistanceUnit } from "../lib/units.mjs";
import { useLang } from "./useLang";

export default function UnitToggle({
  unit,
  onChange,
}: {
  unit: DistanceUnit;
  onChange: (unit: DistanceUnit) => void;
}) {
  const { t } = useLang();
  return (
    <div role="group" aria-label={t("距離單位")} className="flex gap-1">
      {(["yd", "m"] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={unit === value}
          onClick={() => {
            setUnit(value);
            onChange(value);
          }}
          className={`min-h-[44px] min-w-[52px] px-3 rounded-lg border text-sm font-bold cursor-pointer ${
            unit === value
              ? "bg-emerald-800 border-emerald-800 text-white"
              : "bg-white border-stone-300 text-stone-700"
          }`}
        >
          {t(value === "yd" ? "碼" : "公尺")}
        </button>
      ))}
    </div>
  );
}
