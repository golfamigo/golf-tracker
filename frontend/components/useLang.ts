"use client";

import { useCallback, useSyncExternalStore } from "react";
import { getLang, subscribeLang, translate, type Lang } from "../lib/i18n.mjs";

/** 靜態頁面先以中文輸出，載入後換成手機語言或使用者的選擇。 */
export function useLang() {
  const lang = useSyncExternalStore(subscribeLang, () => getLang(), (): Lang => "zh");
  const t = useCallback(
    (source: string, values?: Record<string, string | number>) => translate(lang, source, values),
    [lang],
  );
  return { lang, t };
}
