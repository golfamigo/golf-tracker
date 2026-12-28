import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getLang, setLang, translate } from "../lib/i18n.mjs";
import { EN } from "../lib/i18n-en.mjs";
import { describeSuggestionPrompt } from "../lib/scorecard-logic.mjs";

const SCREENS = ["TapRecorder", "ClubPad", "ClubAdvice", "StatsWorkspace", "CoachCards", "UnitToggle", "ScorecardWorkspace", "HoleMapPanel", "EventsList", "ClubsManager", "MapWorkspace", "MapCanvas"];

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

test("messages built by the libraries are translated on the English screens", () => {
  const han = /[\u4e00-\u9fff]/;
  const samples = [
    "樹林間草地",
    "不確定（虛線）",
    "2026-12-21 22:00 – 隔日 01:30",
    "隱藏前一筆（7 號鐵）",
    "這是兩圈加總：這座 9 洞球場同一場打了多圈，目前桿數為兩圈累加，不會自動拆成兩場。",
    "最近 3 場平均比最早 3 場少 4 桿。",
    "最近一場比 1 場前多了 2 桿（只比這兩場）。",
    "無法連線，請檢查網路後再試。",
    "伺服器回傳錯誤（HTTP 500），請稍後再試。",
  ];
  for (const sample of samples) {
    const english = translate("en", sample);
    assert.ok(!han.test(english), `${sample} => ${english}`);
  }
  const dictionary = readFileSync(new URL("../lib/i18n-en.mjs", import.meta.url), "utf8");
  const keys = [...dictionary.matchAll(/^\s*"((?:[^"\\]|\\.)+)":/gm)].map((m) => m[1]);
  assert.deepEqual(keys.filter((k, i) => keys.indexOf(k) !== i), []);
});

test("the same Chinese word can have a different English form for totals", () => {
  assert.equal(translate("en", "推桿"), "Putter");
  assert.equal(translate("en", "推桿#total"), "Putts");
  assert.equal(translate("en", "罰桿#total"), "Penalties");
  assert.equal(translate("zh", "罰桿#column"), "罰桿");
  // 自訂名稱原樣保留
  assert.equal(translate("zh", "7鐵#a"), "7鐵#a");
  assert.equal(translate("en", "7鐵#a"), "7鐵#a");
});

test("suggestion buttons are translated and nothing prints a library label directly", () => {
  const han = /[\u4e00-\u9fff]/;
  const events = new Map([
    [1, { id: 1, tag_name: "5 號木桿", tag_kind: "club" }],
    [2, { id: 2, tag_name: "7 號鐵桿", tag_kind: "club" }],
  ]);
  for (const suggestion_type of ["club_switch", "provisional_ball"]) {
    const prompt = describeSuggestionPrompt(
      { suggestion_type, target_event_id: 1, paired_event_id: 2, hole_number: 2, time_diff_seconds: 7, distance_m: 2 },
      events,
    );
    for (const text of [prompt.title, prompt.detail, prompt.acceptLabel, prompt.rejectLabel]) {
      assert.ok(!han.test(translate("en", text)), `${text} => ${translate("en", text)}`);
    }
  }
  for (const name of SCREENS) {
    const source = readFileSync(new URL(`../components/${name}.tsx`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /\{\s*\w*[Pp]rompt\.\w+\s*\}/, name);
  }
});
