import { test } from "node:test";
import assert from "node:assert/strict";
import { translate } from "../lib/i18n.mjs";
import { describeFix, LocationTracker } from "../lib/location.mjs";
import { placeDistanceLabels } from "../lib/hole-map-art.mjs";

test("light turns green within 5 m, yellow within 10 m, red beyond", () => {
  assert.deepEqual([3, 5].map((m) => describeFix(m).light), ["green", "green"]);
  assert.deepEqual([5.1, 10].map((m) => describeFix(m).light), ["yellow", "yellow"]);
  assert.deepEqual([10.4, 80].map((m) => describeFix(m).light), ["red", "red"]);
  // 顯示的數字要和燈號一致
  assert.match(describeFix(10.4).text, /±11 公尺/);
  assert.match(describeFix(15).text, /建議等一下再記/);
  assert.match(describeFix(15.1).text, /±16 公尺，照樣能記桿，但這一筆不算距離/);
});

test("no fix yet is red, and every light has an English version", () => {
  const notices = [];
  let success = null;
  const tracker = new LocationTracker({
    geolocation: { watchPosition: (ok) => ((success = ok), 1), clearWatch() {} },
    now: () => 1000,
    setTimer: () => 1,
    clearTimer() {},
    onStatusChange: (notice) => notices.push(notice),
  });
  tracker.start();
  assert.equal(notices.at(-1).light, "red");
  assert.equal(notices.at(-1).label, "定位中");
  for (const accuracy of [4, 8, 12, 30]) {
    success({ coords: { latitude: 0.5, longitude: 0.5, accuracy }, timestamp: 1000 });
  }
  tracker.stop();
  const han = /[\u4e00-\u9fff]/;
  for (const { label, text } of notices) {
    assert.ok(!han.test(translate("en", label)), label);
    assert.ok(!han.test(translate("en", text)), text);
  }
});

test("rough positions get no distance label on the hole map", () => {
  const shot = (order, y, accuracy_m) => ({
    order, rawX: 100, rawY: y, x: 100, y,
    event: { id: order, tag_kind: "club", current_lat: y / 100000, current_lon: 0, accuracy_m },
  });
  const size = { width: 300, height: 600 };
  const count = (accuracy) =>
    placeDistanceLabels([shot(1, 100, 4), shot(2, 300, accuracy)], String, size).length;
  assert.equal(count(15), 1);
  assert.equal(count(null), 1);
  assert.equal(count(16), 0);
});
