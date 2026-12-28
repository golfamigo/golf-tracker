"use client";

import { setLang } from "../lib/i18n.mjs";
import { useLang } from "./useLang";

export default function LangToggle() {
  const { lang } = useLang();
  return (
    <button
      type="button"
      onClick={() => setLang(lang === "zh" ? "en" : "zh")}
      className="text-sm font-bold underline underline-offset-4 cursor-pointer"
    >
      {lang === "zh" ? "English" : "中文"}
    </button>
  );
}
