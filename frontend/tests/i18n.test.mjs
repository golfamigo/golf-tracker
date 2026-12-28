import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getLang, setLang, translate } from "../lib/i18n.mjs";
import { EN } from "../lib/i18n-en.mjs";

const SCREENS = ["TapRecorder", "ClubPad", "ClubAdvice", "StatsWorkspace", "CoachCards", "UnitToggle", "ScorecardWorkspace", "HoleMapPanel"];

test("every Chinese phrase on the main screens has an English version", () => {
  const missing = [];
  for (const name of SCREENS) {
    const source = readFileSync(new URL(`../components/${name}.tsx`, import.meta.url), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    for (const [, phrase] of code.matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)) {
      if (EN[phrase] === undefined) missing.push(`${name}: ${phrase}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("phone language picks Chinese or English, and the choice is remembered", () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(getLang(storage, "zh-TW"), "zh");
  assert.equal(getLang(storage, "ja-JP"), "en");
  setLang("zh", storage);
  assert.equal(getLang(storage, "en-US"), "zh");
});

test("composed messages are translated piece by piece", () => {
  assert.equal(translate("en", "7 號鐵・已記下位置（誤差 ±5 公尺）"), "7-iron · position saved (±5 m)");
  assert.equal(translate("en", "已上傳 {n} 筆", { n: 3 }), "3 uploaded");
  assert.equal(translate("zh", "已上傳 {n} 筆", { n: 3 }), "已上傳 3 筆");
  assert.equal(translate("en", "沒有翻譯的句子"), "沒有翻譯的句子");
});
