import { TAG_UID_PATTERN } from "./uid.mjs";

export const DB_NAME = "golf-tracker-local-v1";
export const DB_VERSION = 2;
export const STORE_NAME = "tap_records";
export const DEVICE_META_STORE = "device_meta";
export const UPLOAD_STATE_STORE = "upload_state";

// 球桿名稱快取獨立存放於專屬 IndexedDB，絕不升級 golf-tracker-local-v1，
// 確保退回第 2 步舊版後手機仍能正常讀取與記錄。
export const TAG_CACHE_DB_NAME = "golf-tracker-tags-v1";
export const TAG_CACHE_DB_VERSION = 1;
export const TAG_BINDINGS_STORE = "tag_bindings";

const DEVICE_ID_KEY = "device_id";
export const PHONE_DEVICE_ID_PATTERN =
  /^phone-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * 產生符合 api_contract.json v1.2 的 phone-<UUID> 識別碼。
 * @param {() => string} [uuidFn]
 */
export function generatePhoneDeviceId(uuidFn) {
  if (typeof uuidFn === "function") {
    const id = `phone-${uuidFn()}`;
    if (PHONE_DEVICE_ID_PATTERN.test(id)) {
      return id;
    }
  }
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return `phone-${globalThis.crypto.randomUUID()}`;
  }
  const bytes = new Uint8Array(16);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `phone-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 驗證待寫入紀錄結構，確保符合紅線（無假值、座標成對、UID 合規）。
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

function makeUpgradeBlockedError() {
  return Object.assign(new Error("IndexedDB upgrade blocked by another tab"), {
    name: "UpgradeBlockedError",
    code: "STORAGE_UPGRADE_BLOCKED",
  });
}

/**
 * 建立 IndexedDB v2 儲存配接器：
 * - tap_records 只增不改、不刪、不重編，保留第 1 步所有紀錄。
 * - device_meta 與 upload_state 獨立存放裝置識別與上傳狀態。
 * - 處理 onblocked，避免舊分頁未關導致永遠停在讀取中。
 *
 * @param {IDBFactory | null | undefined} [idb]
 * @param {{ generateUuid?: () => string }} [options]
 */
export function createIndexedDbTapStore(idb = globalThis.indexedDB, options = {}) {
  /** @type {Promise<IDBDatabase> | null} */
  let dbPromise = null;

  function openDb() {
    if (!idb) {
      return Promise.reject(new Error("IndexedDB unavailable"));
    }
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        let req;
        let settled = false;
        const finishReject = (err) => {
          if (!settled) {
            settled = true;
            dbPromise = null;
            reject(err);
          }
        };
        try {
          req = idb.open(DB_NAME, DB_VERSION);
        } catch (error) {
          finishReject(error);
          return;
        }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "seq" });
          }
          if (!db.objectStoreNames.contains(DEVICE_META_STORE)) {
            db.createObjectStore(DEVICE_META_STORE, { keyPath: "key" });
          }
          if (!db.objectStoreNames.contains(UPLOAD_STATE_STORE)) {
            db.createObjectStore(UPLOAD_STATE_STORE, { keyPath: "seq" });
          }
        };
        req.onblocked = () => {
          finishReject(makeUpgradeBlockedError());
        };
        req.onsuccess = () => {
          const db = req.result;
          if (settled) {
            try {
              db.close?.();
            } catch {
              // Ignore close errors after blocked rejection.
            }
            return;
          }
          settled = true;
          db.onversionchange = () => {
            try {
              db.close?.();
            } catch {
              // Ignore close errors on version change.
            }
            dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          finishReject(req.error ?? new Error("Failed to open IndexedDB"));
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

    async getOrCreateDeviceId() {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(DEVICE_META_STORE, "readwrite");
        const metaStore = tx.objectStore(DEVICE_META_STORE);
        let deviceId = "";
        let settled = false;
        const fail = (err) => {
          if (!settled) {
            settled = true;
            reject(err ?? new Error("Failed to read/write device_id"));
          }
        };

        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve(deviceId);
          }
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error);

        const getReq = metaStore.get(DEVICE_ID_KEY);
        getReq.onerror = () => fail(getReq.error);
        getReq.onsuccess = () => {
          const existing = getReq.result;
          if (existing && typeof existing.value === "string" && PHONE_DEVICE_ID_PATTERN.test(existing.value)) {
            deviceId = existing.value;
            return;
          }
          deviceId = generatePhoneDeviceId(options.generateUuid);
          const putReq = metaStore.put({ key: DEVICE_ID_KEY, value: deviceId });
          putReq.onerror = () => fail(putReq.error);
        };
      });
    },

    async loadUploadStates() {
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(UPLOAD_STATE_STORE, "readonly");
        const uploadStore = tx.objectStore(UPLOAD_STATE_STORE);
        const req = uploadStore.getAll();
        let rows = [];
        req.onsuccess = () => {
          rows = Array.isArray(req.result) ? req.result : [];
        };
        req.onerror = () => reject(req.error ?? new Error("Failed to load upload states"));
        tx.oncomplete = () => {
          /** @type {Record<number, any>} */
          const map = {};
          for (const row of rows) {
            map[Number(row.seq)] = Object.freeze({ ...row });
          }
          resolve(map);
        };
        tx.onerror = () => reject(tx.error ?? new Error("Read upload state failed"));
        tx.onabort = () => reject(tx.error ?? new Error("Read upload state aborted"));
      });
    },

    async bindPendingDeviceId(seqs, deviceId) {
      if (!Array.isArray(seqs) || seqs.length === 0) {
        return;
      }
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(UPLOAD_STATE_STORE, "readwrite");
        const uploadStore = tx.objectStore(UPLOAD_STATE_STORE);
        let settled = false;
        const fail = (err) => {
          if (!settled) {
            settled = true;
            reject(err ?? new Error("Failed to bind device_id"));
          }
        };
        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error);

        for (const seq of seqs) {
          const getReq = uploadStore.get(seq);
          getReq.onerror = () => fail(getReq.error);
          getReq.onsuccess = () => {
            if (!getReq.result) {
              const putReq = uploadStore.put({
                seq,
                device_id: deviceId,
                status: "pending",
              });
              putReq.onerror = () => fail(putReq.error);
            }
          };
        }
      });
    },

    async markUploaded(entries) {
      if (!Array.isArray(entries) || entries.length === 0) {
        return;
      }
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(UPLOAD_STATE_STORE, "readwrite");
        const uploadStore = tx.objectStore(UPLOAD_STATE_STORE);
        let settled = false;
        const fail = (err) => {
          if (!settled) {
            settled = true;
            reject(err ?? new Error("Failed to mark uploaded"));
          }
        };
        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error);

        for (const item of entries) {
          const putReq = uploadStore.put({
            seq: Number(item.seq),
            device_id: item.device_id,
            status: "uploaded",
            uploaded_at: item.uploaded_at,
          });
          putReq.onerror = () => fail(putReq.error);
        }
      });
    },

    async markUploadFailed(entries) {
      if (!Array.isArray(entries) || entries.length === 0) {
        return;
      }
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(UPLOAD_STATE_STORE, "readwrite");
        const uploadStore = tx.objectStore(UPLOAD_STATE_STORE);
        let settled = false;
        const fail = (err) => {
          if (!settled) {
            settled = true;
            reject(err ?? new Error("Failed to mark upload failed"));
          }
        };
        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error);

        for (const item of entries) {
          const putReq = uploadStore.put({
            seq: Number(item.seq),
            device_id: item.device_id,
            status: "failed",
            error_code: item.error_code,
            error_message: item.error_message,
          });
          putReq.onerror = () => fail(putReq.error);
        }
      });
    },

    async resetFailedUploadStates(seqs) {
      const targetSet = Array.isArray(seqs) && seqs.length > 0 ? new Set(seqs.map(Number)) : null;
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(UPLOAD_STATE_STORE, "readwrite");
        const uploadStore = tx.objectStore(UPLOAD_STATE_STORE);
        let resetCount = 0;
        let settled = false;
        const fail = (err) => {
          if (!settled) {
            settled = true;
            reject(err ?? new Error("Failed to reset failed upload states"));
          }
        };
        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve(resetCount);
          }
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error);

        const getAllReq = uploadStore.getAll();
        getAllReq.onerror = () => fail(getAllReq.error);
        getAllReq.onsuccess = () => {
          const rows = Array.isArray(getAllReq.result) ? getAllReq.result : [];
          for (const row of rows) {
            if (row.status !== "failed") {
              continue;
            }
            if (targetSet && !targetSet.has(Number(row.seq))) {
              continue;
            }
            resetCount += 1;
            const putReq = uploadStore.put({
              seq: Number(row.seq),
              device_id: row.device_id,
              status: "pending",
            });
            putReq.onerror = () => fail(putReq.error);
          }
        };
      });
    },

    async append(draft) {
      validateDraftRecord(draft);
      const db = await openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(
          [STORE_NAME, DEVICE_META_STORE, UPLOAD_STATE_STORE],
          "readwrite",
        );
        const tapStore = tx.objectStore(STORE_NAME);
        const metaStore = tx.objectStore(DEVICE_META_STORE);
        const uploadStore = tx.objectStore(UPLOAD_STATE_STORE);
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

        const metaReq = metaStore.get(DEVICE_ID_KEY);
        metaReq.onerror = () => fail(metaReq.error);
        metaReq.onsuccess = () => {
          let boundDeviceId =
            metaReq.result &&
            typeof metaReq.result.value === "string" &&
            PHONE_DEVICE_ID_PATTERN.test(metaReq.result.value)
              ? metaReq.result.value
              : "";
          if (!boundDeviceId) {
            boundDeviceId = generatePhoneDeviceId(options.generateUuid);
            const saveMetaReq = metaStore.put({ key: DEVICE_ID_KEY, value: boundDeviceId });
            saveMetaReq.onerror = () => fail(saveMetaReq.error);
          }

          const cursorReq = tapStore.openCursor(null, "prev");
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
            const addReq = tapStore.add(committedRecord);
            addReq.onerror = () => fail(addReq.error);

            const stateReq = uploadStore.put({
              seq: nextSeq,
              device_id: boundDeviceId,
              status: "pending",
            });
            stateReq.onerror = () => fail(stateReq.error);
          };
        };
      });
    },
  });
}

/**
 * 球桿／貼紙名稱獨立 IndexedDB 快取（golf-tracker-tags-v1 v1）。
 * 與主資料庫 golf-tracker-local-v1（v2）完全分離：
 * - 任何讀寫失敗、阻擋或逾時均不影響主資料庫之刷卡存檔與補傳。
 * - 退回第 2 步舊版時主資料庫仍為版本 2，完全相容。
 *
 * @param {IDBFactory | null | undefined} [idb]
 */
export function createIndexedDbTagCache(idb = globalThis.indexedDB) {
  /** @type {Promise<IDBDatabase> | null} */
  let dbPromise = null;

  function openTagDb() {
    if (!idb) {
      return Promise.reject(new Error("IndexedDB unavailable"));
    }
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        let req;
        let settled = false;
        const finishReject = (err) => {
          if (!settled) {
            settled = true;
            dbPromise = null;
            reject(err);
          }
        };
        try {
          req = idb.open(TAG_CACHE_DB_NAME, TAG_CACHE_DB_VERSION);
        } catch (error) {
          finishReject(error);
          return;
        }
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(TAG_BINDINGS_STORE)) {
            db.createObjectStore(TAG_BINDINGS_STORE, { keyPath: "tag_uid" });
          }
        };
        req.onblocked = () => {
          finishReject(makeUpgradeBlockedError());
        };
        req.onsuccess = () => {
          const db = req.result;
          if (settled) {
            try {
              db.close?.();
            } catch {
              // Ignore close errors.
            }
            return;
          }
          settled = true;
          db.onversionchange = () => {
            try {
              db.close?.();
            } catch {
              // Ignore close errors.
            }
            dbPromise = null;
          };
          resolve(db);
        };
        req.onerror = () => {
          finishReject(req.error ?? new Error("Failed to open tag cache IndexedDB"));
        };
      });
    }
    return dbPromise;
  }

  return Object.freeze({
    async loadTagBindings() {
      const db = await openTagDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(TAG_BINDINGS_STORE, "readonly");
        const tagStore = tx.objectStore(TAG_BINDINGS_STORE);
        const req = tagStore.getAll();
        let rows = [];
        req.onsuccess = () => {
          rows = Array.isArray(req.result) ? req.result : [];
        };
        req.onerror = () => reject(req.error ?? new Error("Failed to load tag bindings"));
        tx.oncomplete = () => {
          /** @type {Record<string, any>} */
          const map = {};
          for (const row of rows) {
            if (row && typeof row.tag_uid === "string") {
              map[row.tag_uid.toUpperCase()] = Object.freeze({ ...row });
            }
          }
          resolve(map);
        };
        tx.onerror = () => reject(tx.error ?? new Error("Read tag bindings failed"));
        tx.onabort = () => reject(tx.error ?? new Error("Read tag bindings aborted"));
      });
    },

    async saveTagBindings(tags) {
      const db = await openTagDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(TAG_BINDINGS_STORE, "readwrite");
        const tagStore = tx.objectStore(TAG_BINDINGS_STORE);
        let settled = false;
        const fail = (err) => {
          if (!settled) {
            settled = true;
            reject(err ?? new Error("Failed to save tag bindings"));
          }
        };
        tx.oncomplete = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        tx.onerror = () => fail(tx.error);
        tx.onabort = () => fail(tx.error);

        const clearReq = tagStore.clear();
        clearReq.onerror = () => fail(clearReq.error);
        clearReq.onsuccess = () => {
          const list = Array.isArray(tags) ? tags : Object.values(tags ?? {});
          for (const item of list) {
            if (
              !item ||
              typeof item.tag_uid !== "string" ||
              (item.status !== "active" && item.status !== "disabled")
            ) {
              continue;
            }
            const uid = item.tag_uid.toUpperCase();
            const putReq = tagStore.put({
              tag_uid: uid,
              status: item.status,
              tag_kind: item.tag_kind ?? null,
              club_code: item.club_code ?? null,
              display_name: item.display_name ?? null,
              club_category: item.club_category ?? null,
              updated_at: item.updated_at ?? null,
            });
            putReq.onerror = () => fail(putReq.error);
          }
        };
      });
    },
  });
}

/**
 * 使用者要求刪除全部資料時清掉本機兩個資料庫的內容（保留資料庫與表結構，其他分頁開著也清得掉）。
 */
export async function clearLocalData(idb = globalThis.indexedDB) {
  if (!idb) return;
  await clearDatabase(idb, DB_NAME, DB_VERSION, {
    [STORE_NAME]: "seq",
    [DEVICE_META_STORE]: "key",
    [UPLOAD_STATE_STORE]: "seq",
  });
  await clearDatabase(idb, TAG_CACHE_DB_NAME, TAG_CACHE_DB_VERSION, { [TAG_BINDINGS_STORE]: "tag_uid" });
}

function clearDatabase(idb, name, version, stores) {
  return new Promise((resolve, reject) => {
    const request = idb.open(name, version);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const [store, keyPath] of Object.entries(stores)) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath });
      }
    };
    request.onblocked = () => reject(makeUpgradeBlockedError());
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
    request.onsuccess = () => {
      const db = request.result;
      const names = Object.keys(stores);
      const tx = db.transaction(names, "readwrite");
      for (const store of names) tx.objectStore(store).clear();
      tx.oncomplete = () => {
        db.close?.();
        resolve();
      };
      tx.onerror = tx.onabort = () => {
        db.close?.();
        reject(tx.error ?? new Error("Clear transaction failed"));
      };
    };
  });
}

/**
 * 測試用記憶體球桿名稱快取（與 createMemoryTapStore 隔離）。
 *
 * @param {Record<string, any>} [initialBindings]
 */
export function createMemoryTagCache(initialBindings = {}) {
  /** @type {Map<string, any>} */
  const tagBindings = new Map();
  for (const [uid, entry] of Object.entries(initialBindings ?? {})) {
    if (entry && (entry.status === "active" || entry.status === "disabled")) {
      tagBindings.set(uid.toUpperCase(), { ...entry, tag_uid: uid.toUpperCase() });
    }
  }
  return Object.freeze({
    async loadTagBindings() {
      /** @type {Record<string, any>} */
      const map = {};
      for (const [uid, value] of tagBindings.entries()) {
        map[uid] = Object.freeze({ ...value });
      }
      return map;
    },
    async saveTagBindings(tags) {
      tagBindings.clear();
      const list = Array.isArray(tags) ? tags : Object.values(tags ?? {});
      for (const item of list) {
        if (
          !item ||
          typeof item.tag_uid !== "string" ||
          (item.status !== "active" && item.status !== "disabled")
        ) {
          continue;
        }
        const uid = item.tag_uid.toUpperCase();
        tagBindings.set(uid, {
          tag_uid: uid,
          status: item.status,
          tag_kind: item.tag_kind ?? null,
          club_code: item.club_code ?? null,
          display_name: item.display_name ?? null,
          club_category: item.club_category ?? null,
          updated_at: item.updated_at ?? null,
        });
      }
    },
  });
}

/**
 * 測試用只增儲存（模擬落盤、重開保留與上傳狀態管理）。
 *
 * @param {any[]} [backingRows]
 * @param {{ deviceId?: string, uploadStates?: Map<number, any> }} [options]
 */
export function createMemoryTapStore(backingRows = [], options = {}) {
  let deviceId = options.deviceId ?? "";
  /** @type {Map<number, any>} */
  const uploadStates = options.uploadStates ?? new Map();

  function ensureDeviceId() {
    if (!deviceId || !PHONE_DEVICE_ID_PATTERN.test(deviceId)) {
      deviceId = generatePhoneDeviceId();
    }
    return deviceId;
  }

  return Object.freeze({
    async loadAll() {
      return sortNewestFirst(backingRows);
    },
    async getOrCreateDeviceId() {
      return ensureDeviceId();
    },
    async loadUploadStates() {
      /** @type {Record<number, any>} */
      const map = {};
      for (const [seq, value] of uploadStates.entries()) {
        map[seq] = Object.freeze({ ...value });
      }
      return map;
    },
    async bindPendingDeviceId(seqs, targetDeviceId) {
      for (const seq of seqs) {
        if (!uploadStates.has(seq)) {
          uploadStates.set(seq, {
            seq,
            device_id: targetDeviceId,
            status: "pending",
          });
        }
      }
    },
    async markUploaded(entries) {
      for (const item of entries) {
        uploadStates.set(Number(item.seq), {
          seq: Number(item.seq),
          device_id: item.device_id,
          status: "uploaded",
          uploaded_at: item.uploaded_at,
        });
      }
    },
    async markUploadFailed(entries) {
      for (const item of entries) {
        uploadStates.set(Number(item.seq), {
          seq: Number(item.seq),
          device_id: item.device_id,
          status: "failed",
          error_code: item.error_code,
          error_message: item.error_message,
        });
      }
    },
    async resetFailedUploadStates(seqs) {
      const targetSet = Array.isArray(seqs) && seqs.length > 0 ? new Set(seqs.map(Number)) : null;
      let count = 0;
      for (const [seq, value] of uploadStates.entries()) {
        if (value.status !== "failed") {
          continue;
        }
        if (targetSet && !targetSet.has(Number(seq))) {
          continue;
        }
        count += 1;
        uploadStates.set(Number(seq), {
          seq: Number(seq),
          device_id: value.device_id,
          status: "pending",
        });
      }
      return count;
    },
    async append(draft) {
      validateDraftRecord(draft);
      const boundDeviceId = ensureDeviceId();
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
      uploadStates.set(nextSeq, {
        seq: nextSeq,
        device_id: boundDeviceId,
        status: "pending",
      });
      return record;
    },
  });
}
