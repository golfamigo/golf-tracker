/**
 * 規格相容的記憶體 IndexedDB 測試後端，支援多 store 交易、v1 預先建立、v1→v2 升版、
 * onblocked 模擬與寫入失敗注入。
 */
export function createFakeIndexedDb({
  failOnAdd = null,
  blockNextOpen = false,
  seedV1TapRecords = null,
  seedV2State = null,
  dbName = "golf-tracker-local-v1",
} = {}) {
  const databases = new Map();
  let shouldBlock = blockNextOpen;

  if (seedV2State && typeof seedV2State === "object") {
    const tapRows = new Map();
    for (const rec of seedV2State.tapRecords ?? []) {
      tapRows.set(rec.seq, { ...rec });
    }
    const metaRows = new Map();
    if (seedV2State.deviceId) {
      metaRows.set("device_id", { key: "device_id", value: seedV2State.deviceId });
    }
    const uploadRows = new Map();
    for (const st of seedV2State.uploadStates ?? []) {
      uploadRows.set(st.seq, { ...st });
    }
    databases.set(dbName, {
      version: 2,
      stores: new Map([
        ["tap_records", { keyPath: "seq", rows: tapRows }],
        ["device_meta", { keyPath: "key", rows: metaRows }],
        ["upload_state", { keyPath: "seq", rows: uploadRows }],
      ]),
    });
  } else if (Array.isArray(seedV1TapRecords)) {
    const rows = new Map();
    for (const rec of seedV1TapRecords) {
      rows.set(rec.seq, { ...rec });
    }
    databases.set(dbName, {
      version: 1,
      stores: new Map([["tap_records", { keyPath: "seq", rows }]]),
    });
  }

  function getOrCreateDbState(name) {
    if (!databases.has(name)) {
      databases.set(name, {
        version: 0,
        stores: new Map(),
      });
    }
    return databases.get(name);
  }

  function makeDbHandle(dbState) {
    return {
      onversionchange: null,
      close() {},
      objectStoreNames: {
        contains(storeName) {
          return dbState.stores.has(storeName);
        },
      },
      createObjectStore(storeName, options) {
        if (!dbState.stores.has(storeName)) {
          dbState.stores.set(storeName, {
            keyPath: options?.keyPath ?? "seq",
            rows: new Map(),
          });
        }
        return {};
      },
      transaction(storeNames, mode) {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        for (const sName of names) {
          if (!dbState.stores.has(sName)) {
            throw new Error(`Object store ${sName} not found`);
          }
        }

        const staged = new Map();
        for (const sName of names) {
          staged.set(sName, new Map(dbState.stores.get(sName).rows));
        }

        const tx = {
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          _pendingOps: 0,
          _aborted: false,
          _scheduleCheckComplete() {
            queueMicrotask(() => {
              if (tx._aborted || tx._pendingOps > 0) {
                return;
              }
              if (mode === "readwrite") {
                for (const sName of names) {
                  dbState.stores.get(sName).rows = staged.get(sName);
                }
              }
              tx.oncomplete?.();
            });
          },
          objectStore(requestedName) {
            if (!names.includes(requestedName)) {
              throw new Error(`Store ${requestedName} not in transaction`);
            }
            const storeMeta = dbState.stores.get(requestedName);
            const rowsMap = staged.get(requestedName);
            return {
              get(key) {
                const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                tx._pendingOps += 1;
                queueMicrotask(() => {
                  const found = rowsMap.get(key);
                  req.result = found ? { ...found } : undefined;
                  tx._pendingOps -= 1;
                  req.onsuccess?.();
                  tx._scheduleCheckComplete();
                });
                return req;
              },
              getAll() {
                const req = { result: null, error: null, onsuccess: null, onerror: null };
                tx._pendingOps += 1;
                queueMicrotask(() => {
                  req.result = [...rowsMap.values()].map((r) => ({ ...r }));
                  tx._pendingOps -= 1;
                  req.onsuccess?.();
                  tx._scheduleCheckComplete();
                });
                return req;
              },
              openCursor(_range, direction) {
                const req = { result: null, error: null, onsuccess: null, onerror: null };
                tx._pendingOps += 1;
                queueMicrotask(() => {
                  const keys = [...rowsMap.keys()].sort((a, b) => Number(a) - Number(b));
                  if (keys.length === 0) {
                    req.result = null;
                  } else {
                    const chosenKey = direction === "prev" ? keys[keys.length - 1] : keys[0];
                    req.result = {
                      key: chosenKey,
                      value: { ...rowsMap.get(chosenKey) },
                    };
                  }
                  tx._pendingOps -= 1;
                  req.onsuccess?.();
                  tx._scheduleCheckComplete();
                });
                return req;
              },
              put(record) {
                const req = { result: null, error: null, onsuccess: null, onerror: null };
                tx._pendingOps += 1;
                queueMicrotask(() => {
                  const key = record[storeMeta.keyPath];
                  rowsMap.set(key, { ...record });
                  req.result = key;
                  tx._pendingOps -= 1;
                  req.onsuccess?.();
                  tx._scheduleCheckComplete();
                });
                return req;
              },
              clear() {
                const req = { result: undefined, error: null, onsuccess: null, onerror: null };
                tx._pendingOps += 1;
                queueMicrotask(() => {
                  rowsMap.clear();
                  tx._pendingOps -= 1;
                  req.onsuccess?.();
                  tx._scheduleCheckComplete();
                });
                return req;
              },
              add(record) {
                const req = { result: null, error: null, onsuccess: null, onerror: null };
                tx._pendingOps += 1;
                queueMicrotask(() => {
                  const key = record[storeMeta.keyPath];
                  if (failOnAdd && requestedName === "tap_records") {
                    const err = typeof failOnAdd === "function" ? failOnAdd(record) : failOnAdd;
                    tx._aborted = true;
                    tx.error = err;
                    req.error = err;
                    tx._pendingOps -= 1;
                    req.onerror?.();
                    tx.onabort?.();
                    return;
                  }
                  if (rowsMap.has(key)) {
                    const err = Object.assign(new Error("Duplicate key"), {
                      name: "ConstraintError",
                    });
                    tx._aborted = true;
                    tx.error = err;
                    req.error = err;
                    tx._pendingOps -= 1;
                    req.onerror?.();
                    tx.onabort?.();
                    return;
                  }
                  rowsMap.set(key, { ...record });
                  req.result = key;
                  tx._pendingOps -= 1;
                  req.onsuccess?.();
                  tx._scheduleCheckComplete();
                });
                return req;
              },
            };
          },
        };

        return tx;
      },
    };
  }

  return {
    open(name, version = 1) {
      const req = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onblocked: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        if (shouldBlock) {
          shouldBlock = false;
          req.onblocked?.();
          return;
        }
        const dbState = getOrCreateDbState(name);
        if (dbState.version > version) {
          req.error = Object.assign(
            new Error(
              `The requested version (${version}) is less than the existing version (${dbState.version}).`,
            ),
            { name: "VersionError" },
          );
          req.onerror?.();
          return;
        }
        const handle = makeDbHandle(dbState);
        req.result = handle;
        if (dbState.version < version) {
          dbState.version = version;
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });
      return req;
    },
    _dumpRows(name, storeName = "tap_records") {
      return [...(databases.get(name)?.stores.get(storeName)?.rows.values() ?? [])];
    },
    _getVersion(name) {
      return databases.get(name)?.version ?? 0;
    },
    _listStoreNames(name) {
      return [...(databases.get(name)?.stores.keys() ?? [])];
    },
  };
}
