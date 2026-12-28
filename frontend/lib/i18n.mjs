/**
 * 介面語言：以中文原文當鍵值。查不到翻譯就顯示中文。
 * 含 {name} 的鍵值同時可比對程式組好的訊息（例如定位提示）。
 */

import { EN } from "./i18n-en.mjs";

export const LANG_KEY = "golf-tracker-lang-v1";

const listeners = new Set();
let patterns = null;

function safeStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function detectLang(language) {
  return !language || /^zh/i.test(language) ? "zh" : "en";
}

export function getLang(storage = safeStorage(), language = globalThis.navigator?.language) {
  let saved = null;
  try {
    saved = storage?.getItem(LANG_KEY) ?? null;
  } catch {
    // 讀不到就看手機語言
  }
  return saved === "zh" || saved === "en" ? saved : detectLang(language);
}

export function setLang(lang, storage = safeStorage()) {
  try {
    storage?.setItem(LANG_KEY, lang);
  } catch {
    // 存不了只影響下次開啟
  }
  for (const listener of listeners) listener();
}

export function subscribeLang(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function fill(template, values) {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (whole, key) => (key in values ? String(values[key]) : whole));
}

function buildPatterns() {
  return Object.entries(EN)
    .filter(([source]) => /\{\w+\}/.test(source))
    .map(([source, target]) => {
      const names = [];
      const body = source
        .split(/(\{\w+\})/)
        .map((part) => {
          const name = /^\{(\w+)\}$/.exec(part)?.[1];
          if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          names.push(name);
          return "(.+?)";
        })
        .join("");
      // 固定文字越多越具體，先比對
      const weight = source.replace(/\{\w+\}/g, "").length;
      return { regex: new RegExp(`^${body}$`, "s"), names, target, weight };
    })
    .sort((a, b) => b.weight - a.weight);
}

// 同一個中文詞在英文有兩種說法時，鍵值加「#用途」區分；中文顯示時去掉
// 只認得下面兩種用途，球桿自訂名稱裡的「#」不受影響
const CONTEXT = /#(?:total|column)$/;

export function translate(lang, source, values) {
  if (source === null || source === undefined) return source;
  if (lang === "zh") return fill(source.replace(CONTEXT, ""), values);
  const direct = EN[source] ?? EN[source.replace(CONTEXT, "")];
  if (direct !== undefined) return fill(direct, values);
  // 「球桿・位置說明」這類組合訊息逐段翻譯
  if (source.includes("・")) {
    return source
      .split("・")
      .map((part) => translate(lang, part, values))
      .join(" · ");
  }
  patterns ??= buildPatterns();
  for (const { regex, names, target } of patterns) {
    const match = regex.exec(source);
    if (match) {
      // 括號內的內容（球桿名稱、狀態）也一併翻譯
      const found = Object.fromEntries(names.map((name, i) => [name, translate(lang, match[i + 1])]));
      return fill(target, found);
    }
  }
  return fill(source, values);
}
