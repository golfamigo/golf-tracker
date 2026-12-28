import { test } from "node:test";
import assert from "node:assert/strict";

import {
  applyUndoAcks,
  BUTTON_CLUBS,
  buttonBinding,
  createRepeatGuard,
  createRetryGate,
  DEFAULT_BAG_CODES,
  loadBag,
  PENALTY_BUTTON,
  PENALTY_TYPES,
  penaltyStrokes,
  recordKey,
  setUndone,
  summarizeRound,
  syncUndoState,
  toggleBagCode,
} from "../lib/club-buttons.mjs";
import { createMemoryTapStore } from "../lib/storage.mjs";
import { resolveTagDisplay } from "../lib/tags-client.mjs";
import { TapController } from "../lib/tap-controller.mjs";
import { TAG_UID_PATTERN } from "../lib/uid.mjs";

const NOW = Date.parse("2026-12-28T04:00:00Z");
const uidOf = (code) => BUTTON_CLUBS.find((club) => club.code === code).uid;
const record = (seq, tag_uid, minutesAgo) => ({
  seq,
  tag_uid,
  utc_time: new Date(NOW - minutesAgo * 60_000).toISOString(),
});

test("按鍵識別碼符合 tag_uid 格式、不重複，長度不會與實體 NFC UID 相撞", () => {
  const uids = [...BUTTON_CLUBS, PENALTY_BUTTON].map((button) => button.uid);
  assert.equal(new Set(uids).size, uids.length);
  for (const uid of uids) {
    assert.match(uid, TAG_UID_PATTERN);
    assert.equal(uid.length, 12);
  }
  assert.equal(DEFAULT_BAG_CODES.length, 14);
  assert.equal(resolveTagDisplay(uidOf("7I"), {}).displayName, "7 號鐵");
  assert.equal(resolveTagDisplay(PENALTY_BUTTON.uid, {}).isPenalty, true);
  assert.equal(buttonBinding("04AABBCCDDEE01"), null);
});

test("同一顆按鍵冷卻內不重複記：球桿 2 秒、罰桿 0.5 秒，各自計時", () => {
  const guard = createRepeatGuard();
  assert.equal(guard.accept(uidOf("7I"), 0), true);
  assert.equal(guard.accept(uidOf("7I"), 1_999), false);
  assert.equal(guard.accept(uidOf("PT"), 1_999), true);
  assert.equal(guard.accept(uidOf("7I"), 2_000), true);
  assert.equal(guard.accept(PENALTY_BUTTON.uid, 0), true);
  assert.equal(guard.accept(PENALTY_BUTTON.uid, 400), false);
  assert.equal(guard.accept(PENALTY_BUTTON.uid, 500), true);
});

test("本場桿數：含罰桿、推桿另計，撤銷與未綁定不算，超過 3 小時是上一場", () => {
  const records = [
    record(5, uidOf("PT"), 1),
    record(4, PENALTY_BUTTON.uid, 5),
    record(3, "04AABBCCDDEE01", 6),
    record(2, uidOf("1W"), 10),
    record(1, uidOf("1W"), 10 + 181),
  ];
  const all = summarizeRound(records, {}, {}, NOW);
  assert.deepEqual(
    [all.strokes, all.putts, all.penalties, all.unbound],
    [3, 1, 1, 1],
  );
  const undone = setUndone({}, records[0], true);
  const after = summarizeRound(records, {}, undone, NOW);
  assert.deepEqual([after.strokes, after.putts], [2, 0]);
  assert.equal(after.lastUndone.record.seq, 5);
  assert.equal(after.lastCounted.record.seq, 4);
  assert.equal(summarizeRound(records, {}, {}, NOW + 4 * 3_600_000).strokes, 0);
});

test("球袋：壞掉的儲存用預設，勾選後依球桿順序排列", () => {
  assert.deepEqual(loadBag({ getItem: () => "{" }), [...DEFAULT_BAG_CODES]);
  assert.deepEqual(loadBag({ getItem: () => '["PT","1W","不存在"]' }), ["1W", "PT"]);
  assert.deepEqual(toggleBagCode(["1W", "PT"], "7I"), ["1W", "7I", "PT"]);
  assert.deepEqual(toggleBagCode(["1W", "PT"], "1W"), ["PT"]);
});

test("撤銷同步：上傳後才送 hide，期間改成恢復則保留新決定", async () => {
  const records = [record(2, uidOf("7I"), 1), record(1, uidOf("1W"), 3)];
  let undoState = setUndone({}, records[0], true);
  const posted = [];
  const options = {
    records,
    fetchPage: async () => ({
      kind: "ok",
      data: {
        items: [
          { id: 91, device_id: "phone-a", boot_id: 0, seq: 2 },
          { id: 90, device_id: "phone-b", boot_id: 0, seq: 2 },
        ],
        next_before_id: null,
      },
    }),
    postAdjustment: async (request) => {
      posted.push(request);
      return { kind: "ok" };
    },
  };

  const waiting = await syncUndoState({ ...options, undoState, uploadStates: {} });
  assert.deepEqual(waiting.acks, []);
  assert.equal(posted.length, 0);

  const uploadStates = { 2: { seq: 2, status: "uploaded", device_id: "phone-a" } };
  const sent = await syncUndoState({ ...options, undoState, uploadStates });
  assert.deepEqual(posted, [{ eventId: 91, payload: { action: "hide" } }]);

  const changedMind = setUndone(undoState, records[0], false);
  assert.equal(applyUndoAcks(changedMind, sent.acks)[recordKey(records[0])].done, false);
  undoState = applyUndoAcks(undoState, sent.acks);
  assert.equal(undoState[recordKey(records[0])].done, true);
});

test("不用 NFC 也能按鍵記桿：先存手機、帶當下定位，停止 NFC 不會關掉定位", async () => {
  let watching = 0;
  const locationTracker = {
    start: () => {
      watching = 1;
    },
    stop: () => {
      watching = 0;
    },
    getCurrentSnapshot: () => ({
      lat: 0.0001,
      lon: 0.0002,
      accuracy_m: 4.2,
      location_status: "ok",
    }),
  };
  const controller = new TapController({
    store: createMemoryTapStore(),
    createNdefReader: () => null,
    isSecureContext: true,
    locationTracker,
    now: () => NOW,
  });
  await controller.init();
  controller.startManualRecording();
  // 按鍵記桿中，刷標籤區不再重複顯示定位燈號
  assert.equal(controller.getState().manualActive, true);
  controller.recordManualTap(uidOf("7I"));
  await controller.waitForPendingSaves();

  const state = controller.getState();
  assert.equal(state.records.length, 1);
  assert.equal(state.records[0].tag_uid, uidOf("7I"));
  assert.equal(state.records[0].accuracy_m, 4.2);
  assert.match(state.banner.detail, /^7 號鐵・/);

  controller.stopScanning();
  assert.equal(watching, 1);
  controller.stopManualRecording();
  assert.equal(watching, 0);
  controller.stopManualRecording();
  assert.equal(controller.getState().manualActive, false);
});

test("較舊紀錄的撤銷也找得到；整份清單都沒有就回報", async () => {
  const records = [record(2, uidOf("7I"), 1), record(1, uidOf("1W"), 3)];
  const undoState = setUndone(setUndone({}, records[0], true), records[1], true);
  const uploadStates = {
    1: { seq: 1, status: "uploaded", device_id: "phone-a" },
    2: { seq: 2, status: "uploaded", device_id: "phone-a" },
  };
  // 要找的紀錄在第 8 頁，另一筆不在清單裡
  const result = await syncUndoState({
    records,
    undoState,
    uploadStates,
    fetchPage: async ({ beforeId }) => {
      const page = beforeId === null ? 1 : beforeId;
      return {
        kind: "ok",
        data: {
          items: page === 8 ? [{ id: 5, device_id: "phone-a", boot_id: 0, seq: 1 }] : [],
          next_before_id: page < 9 ? page + 1 : null,
        },
      };
    },
    postAdjustment: async () => ({ kind: "ok" }),
  });
  assert.deepEqual(result.acks.map((a) => a.key), [recordKey(records[1])]);
  assert.deepEqual(result.missing, [recordKey(records[0])]);
});

test("撤銷送不出去時隔一段時間才重試，重設後立刻重試", () => {
  const gate = createRetryGate(30_000);
  assert.equal(gate.waitMs(0), 0);
  gate.failed(1_000);
  assert.equal(gate.waitMs(2_000), 29_000);
  assert.equal(gate.waitMs(31_000), 0);
  gate.failed(40_000);
  gate.reset();
  assert.equal(gate.waitMs(40_001), 0);
});

test("罰桿分類按鍵各有識別碼，前方拋球加兩桿", () => {
  const uids = new Set([...BUTTON_CLUBS, PENALTY_BUTTON, ...PENALTY_TYPES].map((b) => b.uid));
  assert.equal(uids.size, BUTTON_CLUBS.length + 1 + PENALTY_TYPES.length);
  assert.deepEqual(
    PENALTY_TYPES.map((t) => [t.type, t.strokes]),
    [["water", 1], ["ob", 1], ["lost", 1], ["hazard", 1], ["ob", 2], ["lost", 2]],
  );
  const drop = PENALTY_TYPES.find((t) => t.name === "OB +2");
  assert.equal(resolveTagDisplay(drop.uid, {}).isPenalty, true);
  assert.equal(penaltyStrokes(drop.uid), 2);
  assert.equal(penaltyStrokes("04AABBCCDD"), 1);

  const now = Date.now();
  const records = [drop, PENALTY_TYPES[0]].map((type, index) => ({
    seq: index + 1,
    utc_time: new Date(now - 1_000 * (2 - index)).toISOString(),
    tag_uid: type.uid,
  }));
  const summary = summarizeRound(records, {}, {}, now);
  assert.deepEqual([summary.strokes, summary.penalties], [3, 3]);
});
