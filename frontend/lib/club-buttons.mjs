/**
 * 手機按鍵記桿的純邏輯（與瀏覽器全域解耦，便於測試）。
 *
 * - 按鍵記下的仍是一筆原始事件，tag_uid 用 club_catalog.json 的保留識別碼。
 * - 原始紀錄只增不改；「撤銷」只記在另外的衍生狀態，上傳後以伺服器既有的
 *   hide／show 調整同步，永遠可以恢復。
 */
import { BUILTIN_CLUBS, CLUB_CATALOG } from "./club-catalog.mjs";

export const PENALTY_BUTTON_NAME = "罰桿";
export const BAG_STORAGE_KEY = "golf-tracker-bag-v1";
export const UNDO_STORAGE_KEY = "golf-tracker-undo-v1";
export const CLUB_REPEAT_MS = 2_000;
export const PENALTY_REPEAT_MS = 500;
export const ROUND_GAP_MS = 3 * 60 * 60 * 1_000;

export const DEFAULT_BAG_CODES = Object.freeze([
  "1W", "3W", "5W", "4H", "5I", "6I", "7I", "8I", "9I", "PW", "AW", "SW", "LW", "PT",
]);

export const BUTTON_CLUBS = Object.freeze(
  BUILTIN_CLUBS.map((club) =>
    Object.freeze({
      code: club.code,
      name: club.name,
      category: club.category,
      uid: club.button_uid,
    }),
  ),
);

export const PENALTY_BUTTON = Object.freeze({
  code: null,
  name: PENALTY_BUTTON_NAME,
  category: null,
  uid: CLUB_CATALOG.penalty_button_uid,
});

/** 罰桿分類按鍵；strokes 為加幾桿（+2 是前方拋球的當地規則）。 */
export const PENALTY_TYPES = Object.freeze(
  CLUB_CATALOG.penalty_types.map((type) =>
    Object.freeze({
      code: null,
      name: type.name,
      category: null,
      uid: type.button_uid,
      type: type.code,
      strokes: type.strokes,
    }),
  ),
);

const PENALTY_UIDS = new Set([PENALTY_BUTTON, ...PENALTY_TYPES].map((button) => button.uid));

export function penaltyStrokes(tagUid) {
  const uid = String(tagUid).toUpperCase();
  return PENALTY_TYPES.find((type) => type.uid === uid)?.strokes ?? 1;
}

const BINDINGS_BY_UID = new Map(
  [...BUTTON_CLUBS, PENALTY_BUTTON, ...PENALTY_TYPES].map((button) => [
    button.uid,
    Object.freeze({
      tag_uid: button.uid,
      status: "active",
      tag_kind: button.code === null ? "penalty" : "club",
      club_code: button.code,
      display_name: button.name,
      club_category: button.category,
      updated_at: null,
    }),
  ]),
);

/** 保留識別碼的內建綁定；一般實體貼紙回傳 null。 */
export function buttonBinding(tagUid) {
  if (typeof tagUid !== "string") {
    return null;
  }
  return BINDINGS_BY_UID.get(tagUid.toUpperCase()) ?? null;
}

function orderByCatalog(codes) {
  const wanted = new Set(codes);
  return BUTTON_CLUBS.filter((club) => wanted.has(club.code)).map((club) => club.code);
}

export function loadBag(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(BAG_STORAGE_KEY) ?? "null");
    if (Array.isArray(parsed)) {
      const codes = orderByCatalog(parsed);
      if (codes.length > 0) {
        return codes;
      }
    }
  } catch {
    // 讀不到就用預設球袋
  }
  return [...DEFAULT_BAG_CODES];
}

export function toggleBagCode(codes, code) {
  const next = codes.includes(code)
    ? codes.filter((item) => item !== code)
    : [...codes, code];
  return orderByCatalog(next);
}

export function saveBag(storage, codes) {
  try {
    storage?.setItem(BAG_STORAGE_KEY, JSON.stringify(codes));
  } catch {
    // 存不了只影響下次的按鍵排列
  }
}

/** 同一顆按鍵在冷卻時間內的第二下不記；每顆按鍵各自計時。 */
export function createRepeatGuard() {
  const lastAccepted = new Map();
  return {
    accept(uid, nowMs) {
      const windowMs = PENALTY_UIDS.has(uid) ? PENALTY_REPEAT_MS : CLUB_REPEAT_MS;
      const last = lastAccepted.get(uid);
      if (last !== undefined && nowMs - last >= 0 && nowMs - last < windowMs) {
        return false;
      }
      lastAccepted.set(uid, nowMs);
      return true;
    },
  };
}

/** seq 加上時間，避免清掉本機資料後舊的撤銷標記套到新紀錄上。 */
export function recordKey(record) {
  return `${record.seq}|${record.utc_time}`;
}

export function loadUndoState(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(UNDO_STORAGE_KEY) ?? "null");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // 讀不到視為沒有撤銷
  }
  return {};
}

export function saveUndoState(storage, state) {
  try {
    storage?.setItem(UNDO_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function setUndone(state, record, undone) {
  return {
    ...state,
    [recordKey(record)]: { want: undone ? "hide" : "show", done: false },
  };
}

export function isUndone(state, record) {
  return state[recordKey(record)]?.want === "hide";
}

/**
 * 本場紀錄（新到舊）：相鄰間隔不超過 3 小時，且最新一筆距今不超過 3 小時。
 * 與伺服器切分球局的規則一致。
 */
export function currentRoundRecords(records, nowMs) {
  const sorted = [...records].sort(
    (a, b) => Date.parse(b.utc_time) - Date.parse(a.utc_time) || Number(b.seq) - Number(a.seq),
  );
  const round = [];
  let previousMs = nowMs;
  for (const record of sorted) {
    const timeMs = Date.parse(record.utc_time);
    if (!Number.isFinite(timeMs)) {
      continue;
    }
    if (previousMs - timeMs > ROUND_GAP_MS) {
      break;
    }
    round.push(record);
    previousMs = timeMs;
  }
  return round;
}

/** 本場桿數：球桿加罰桿，推桿另計；撤銷與未綁定貼紙不算。 */
export function summarizeRound(records, bindings, undoState, nowMs) {
  let strokes = 0;
  let putts = 0;
  let penalties = 0;
  let unbound = 0;
  let lastCounted = null;
  let lastUndone = null;

  for (const record of currentRoundRecords(records, nowMs)) {
    const uid = String(record.tag_uid).toUpperCase();
    const binding = bindings?.[uid] ?? buttonBinding(uid);
    if (isUndone(undoState, record)) {
      lastUndone ??= { record, binding };
      continue;
    }
    if (!binding) {
      unbound += 1;
      lastCounted ??= { record, binding };
      continue;
    }
    lastCounted ??= { record, binding };
    const weight = binding.tag_kind === "penalty" ? penaltyStrokes(uid) : 1;
    strokes += weight;
    if (binding.tag_kind === "penalty") {
      penalties += weight;
    } else if (binding.club_category === "putter") {
      putts += 1;
    }
  }

  return { strokes, putts, penalties, unbound, lastCounted, lastUndone };
}

/** 已上傳、但撤銷／恢復還沒告訴伺服器的紀錄。 */
export function pendingUndoSync(records, uploadStates, undoState) {
  return records.filter((record) => {
    const entry = undoState[recordKey(record)];
    const upload = uploadStates[record.seq];
    return Boolean(entry && !entry.done && upload?.status === "uploaded" && upload.device_id);
  });
}

/**
 * 把撤銷／恢復送到伺服器。只回傳伺服器確認過的項目，交給 applyUndoAcks 合併。
 */
export async function syncUndoState({
  records,
  uploadStates,
  undoState,
  fetchPage,
  postAdjustment,
  maxPages = 1000,
}) {
  const pending = pendingUndoSync(records, uploadStates, undoState);
  const acks = [];
  if (pending.length === 0) {
    return { acks, needsLogin: false };
  }

  const wanted = new Map(
    pending.map((record) => [`${uploadStates[record.seq].device_id}|${record.seq}`, record]),
  );
  const eventIds = new Map();
  let beforeId = null;
  let reachedEnd = false;
  for (let page = 0; page < maxPages && eventIds.size < wanted.size; page += 1) {
    const result = await fetchPage({ limit: 100, beforeId });
    if (result.kind !== "ok") {
      return { acks, needsLogin: result.kind === "unauthenticated" };
    }
    for (const item of result.data.items) {
      const key = `${item.device_id}|${item.seq}`;
      if (item.boot_id === 0 && wanted.has(key)) {
        eventIds.set(key, item.id);
      }
    }
    beforeId = result.data.next_before_id;
    if (beforeId === null || beforeId === undefined) {
      reachedEnd = true;
      break;
    }
  }

  for (const [key, eventId] of eventIds) {
    const record = wanted.get(key);
    const want = undoState[recordKey(record)].want;
    const result = await postAdjustment({ eventId, payload: { action: want } });
    if (result.kind === "unauthenticated") {
      return { acks, needsLogin: true };
    }
    if (result.kind === "ok") {
      acks.push({ key: recordKey(record), want });
    }
  }
  // 整份清單都找過仍沒有：回報給畫面，不要默默一直重試
  const missing = reachedEnd
    ? [...wanted].filter(([key]) => !eventIds.has(key)).map(([, record]) => recordKey(record))
    : [];
  return { acks, needsLogin: false, missing };
}

export const UNDO_RETRY_MS = 30_000;

/** 失敗後至少隔一段時間才再送；reset() 讓下一次立刻送。 */
export function createRetryGate(minMs = UNDO_RETRY_MS) {
  let blockedUntil = 0;
  return {
    waitMs: (nowMs) => Math.max(0, blockedUntil - nowMs),
    failed: (nowMs) => {
      blockedUntil = nowMs + minMs;
    },
    reset: () => {
      blockedUntil = 0;
    },
  };
}

/** 傳送期間使用者又改了主意時，保留新的決定等下次傳。 */
export function applyUndoAcks(state, acks) {
  const next = { ...state };
  for (const { key, want } of acks) {
    if (next[key]?.want === want) {
      next[key] = { want, done: true };
    }
  }
  return next;
}
