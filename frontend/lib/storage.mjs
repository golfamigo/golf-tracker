import { TAG_UID_PATTERN } from "./uid.mjs";

export const DB_NAME = "golf-tracker-local-v1";
export const DB_VERSION = 1;
export const STORE_NAME = "tap_records";

/**
 * 驗證待寫入紀錄結構，確保符合第 1 步紅線（無假值、座標成對、UID 合規）。
 *
 * @param {any} draft
 */
function validateDraftRecord(draft) {
  if (!draft || typeof draft !== "object") {
    throw new Error("Invalid tap record draft");
  }
  if (typeof draft.tag_uid !== "string" || !TAG_UID_PATTERN.test(draft.tag_uid)) {
    throw new Error("Invalid tag_uid format");
  }
  if (typeof draft.utc_time !== "string" || !draft.utc_time.endsWith("Z")) {
    throw new Error("Invalid utc_time format");
  }
  const hasLat = typeof draft.lat === "number" && Number.isFinite(draft.lat);
  const hasLon = typeof draft.lon === "number" && Number.isFinite(draft.lon);
  if (hasLat !== hasLon) {
    throw new Error("lat and lon must both be numbers or both be null");
  }
  if (!hasLat && (draft.lat !== null || draft.lon !== null || draft.accuracy_m !== null)) {
    throw new Error("Missing location must store null for lat, lon, and accuracy_m");
  }
  if (draft.hdop !== null || draft.sats !== null || draft.battery_mv !== null) {
    throw new Error("Phone-unavailable telemetry fields must remain null");
  }
}

/**
 * @param {any[]} records
 */
function sortNewestFirst(records) {
  return [...records]
    .sort((a, b) => Number(b.seq) - Number(a.seq))
    .map((item) => Object.freeze({ ...item }));
}

/**
 * 建立只增不改、不刪不清空的 IndexedDB 儲存配接器。
 * 僅在 IndexedDB 交易完成（oncomplete）後才回傳成功。
 *
 * @param {IDBFactory | null | undefined} [idb]
 */
export function createIndexedDbTapStore(idb = globalThis.indexedDB) {
  /** @type {Promise<IDBDatabase> | null} */
  let dbPromise = null;

  function openDb() {
    if (!idb) {
      return Promise.reject(new Error("IndexedDB unavailable"));
    }
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        let req;
        try {
          req = idb.open(DB_NAME, DB_VERSION);
        } catch (error) {
          dbPromise = null;
          reject(error);
          return;
        }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "seq" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          dbPromise = null;
          reject(req.error ?? new Error("Failed to open IndexedDB"));
        };
      });
    }
    return dbPromise;
  }

  return Object.freeze({
    async loadAll() {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        let rows = [];
        req.onsuccess = () => {
          rows = Array.isArray(req.result) ? req.result : [];
        };
        req.onerror = () => {
          reject(req.error ?? new Error("Failed to load records"));
        };
        tx.oncomplete = () => {
          resolve(sortNewestFirst(rows));
        };
        tx.onerror = () => {
          reject(tx.error ?? new Error("Read transaction failed"));
        };
        tx.onabort = () => {
          reject(tx.error ?? new Error("Read transaction aborted"));
        };
      });
    },

    async append(draft) {
      validateDraftRecord(draft);
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        /** @type {any} */
        let committedRecord = null;
        let settled = false;

        const fail = (error) => {
          if (!settled) {
            settled = true;
            reject(error ?? new Error("Write transaction failed"));
          }
        };

        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve(Object.freeze({ ...committedRecord }));
          }
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error ?? new Error("Write transaction aborted"));

        const cursorReq = store.openCursor(null, "prev");
        cursorReq.onerror = () => fail(cursorReq.error);
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          const nextSeq = cursor ? Number(cursor.key) + 1 : 1;
          committedRecord = {
            seq: nextSeq,
            tag_uid: draft.tag_uid,
            utc_time: draft.utc_time,
            lat: draft.lat,
            lon: draft.lon,
            accuracy_m: draft.accuracy_m,
            location_status: draft.location_status,
            hdop: null,
            sats: null,
            battery_mv: null,
          };
          const addReq = store.add(committedRecord);
          addReq.onerror = () => fail(addReq.error);
        };
      });
    },
  });
}

/**
 * 測試用只增儲存（模擬落盤與重開網頁保留）。
 *
 * @param {any[]} [backingRows]
 */
export function createMemoryTapStore(backingRows = []) {
  return Object.freeze({
    async loadAll() {
      return sortNewestFirst(backingRows);
    },
    async append(draft) {
      validateDraftRecord(draft);
      const nextSeq = backingRows.reduce(
        (maxSeq, item) => Math.max(maxSeq, Number(item.seq)),
        0,
      ) + 1;
      const record = Object.freeze({
        seq: nextSeq,
        tag_uid: draft.tag_uid,
        utc_time: draft.utc_time,
        lat: draft.lat,
        lon: draft.lon,
        accuracy_m: draft.accuracy_m,
        location_status: draft.location_status,
        hdop: null,
        sats: null,
        battery_mv: null,
      });
      backingRows.push(record);
      return record;
    },
  });
}
