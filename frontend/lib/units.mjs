/** 距離單位：伺服器一律回傳碼，畫面依使用者選擇換算。 */

export const UNIT_KEY = "golf-tracker-unit-v1";

const METRIC_LANGUAGES = /^(de|fr|es|it|nl|sv|nb|no|da|fi|pt|pl|cs|en-AU|en-NZ)\b/i;

function safeStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function defaultUnit(language) {
  return METRIC_LANGUAGES.test(language ?? "") ? "m" : "yd";
}

export function getUnit(storage = safeStorage(), language = globalThis.navigator?.language) {
  let saved = null;
  try {
    saved = storage?.getItem(UNIT_KEY) ?? null;
  } catch {
    // 讀不到就用預設
  }
  return saved === "m" || saved === "yd" ? saved : defaultUnit(language);
}

export function setUnit(unit, storage = safeStorage()) {
  try {
    storage?.setItem(UNIT_KEY, unit);
  } catch {
    // 存不了只影響下次開啟
  }
}

export function convertYards(yards, unit) {
  return unit === "m" ? Math.round(yards * 0.9144) : yards;
}

export function unitLabel(unit) {
  return unit === "m" ? "公尺" : "碼";
}

/** 單位一律由呼叫端傳入：繪製時讀瀏覽器設定會讓伺服器與瀏覽器畫出不同文字。 */
export function formatDistance(yards, unit) {
  return `${convertYards(yards, unit)} ${unitLabel(unit)}`;
}
